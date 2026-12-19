"""HTTP API (see docs/API_CONTRACT.md)."""
from __future__ import annotations

import json
import re
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, StringConstraints, field_validator

from app.ai import executor
from app.connectors.registry import build
from app.core.audit import audit
from app.core.config import get_settings
from app.core.db import tenant_tx
from app.core.permissions import PERMISSIONS, approval_permission
from app.core.ratelimit import limiter
from app.core.security import burn_time, hash_password, issue_token, session_expiry, verify_password
from app.services import memory
from app.services import tasks as task_svc
from app.services.context import Principal

from .deps import COOKIE, current_principal, load_principal, require

router = APIRouter(prefix="/api")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
EmailStr = Annotated[str, StringConstraints(strip_whitespace=True, max_length=254,
                                            pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]


# ---------------- helpers ----------------
def _tenant_info(conn, tenant_id) -> dict:
    t = conn.execute("SELECT id, slug, name, branding, locale, timezone FROM tenants WHERE id=%s",
                     (tenant_id,)).fetchone()
    return {**t, "id": str(t["id"])}


def _me(p: Principal) -> dict:
    return {"id": str(p.user_id), "name": p.name, "email": p.email,
            "department_id": str(p.department_id) if p.department_id else None,
            "roles": list(p.roles), "permissions": sorted(p.permissions)}


# ---------------- public ----------------
@router.get("/health")
def health():
    try:
        with tenant_tx(None) as conn:
            conn.execute("SELECT 1")
        db = "ok"
    except Exception:  # noqa: BLE001
        db = "down"
    return {"status": "ok" if db == "ok" else "degraded", "db": db, "version": "0.1.0"}


@router.get("/public/branding/{slug}")
def public_branding(slug: str):
    with tenant_tx(None) as conn:
        t = conn.execute("SELECT * FROM muse_resolve_tenant(%s)", (slug.lower(),)).fetchone()
    if not t:
        raise HTTPException(404, "empresa não encontrada")
    return {**t["branding"], "company_name": t["branding"].get("company_name") or t["name"]}


# ---------------- auth ----------------
class LoginIn(BaseModel):
    tenant_slug: str = Field(min_length=2, max_length=63)
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


@router.post("/auth/login")
def login(body: LoginIn, request: Request, response: Response):
    ip = request.client.host if request.client else "?"
    slug, email = body.tenant_slug.lower().strip(), body.email.lower()
    if not limiter.allow(f"login:{ip}", 10) or not limiter.allow(f"login:{slug}:{email}", 10):
        raise HTTPException(429, "muitas tentativas; aguarde")
    s = get_settings()
    with tenant_tx(None) as conn:
        t = conn.execute("SELECT * FROM muse_resolve_tenant(%s)", (slug,)).fetchone()
    if not t:
        burn_time()
        raise HTTPException(401, "credenciais inválidas")
    denied = False
    with tenant_tx(t["id"]) as conn:
        u = conn.execute("SELECT * FROM users WHERE email=%s", (email,)).fetchone()
        locked = u and u["locked_until"] and conn.execute("SELECT %s > now() AS l", (u["locked_until"],)).fetchone()["l"]
        # Always spend one bcrypt verification so timing does not reveal unknown/locked/inactive accounts.
        password_ok = verify_password(body.password, u["password_hash"]) if u else (burn_time() or False)
        if not u or not u["is_active"] or locked or not password_ok:
            denied = True
            if u and not locked:
                conn.execute(
                    "UPDATE users SET failed_logins = CASE WHEN locked_until IS NOT NULL AND locked_until <= now() "
                    "THEN 1 ELSE failed_logins + 1 END, locked_until = CASE WHEN (CASE WHEN locked_until IS NOT "
                    "NULL AND locked_until <= now() THEN 1 ELSE failed_logins + 1 END) >= %s "
                    "THEN now() + make_interval(mins => %s) WHEN locked_until <= now() THEN NULL "
                    "ELSE locked_until END WHERE id=%s",
                    (s.login_max_failures, s.login_lock_minutes, u["id"]))
            audit(conn, t["id"], "auth.login", outcome="denied", user_id=u["id"] if u else None,
                  details={"email": email, "reason": "locked" if locked else "invalid"})
    # Raised outside the transaction so the failure counter and audit entry are committed.
    if denied:
        raise HTTPException(401, "credenciais inválidas")
    with tenant_tx(t["id"]) as conn:
        conn.execute("UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=%s", (u["id"],))
        exp = session_expiry()
        sid = conn.execute("INSERT INTO sessions (tenant_id, user_id, expires_at, ip, user_agent) "
                           "VALUES (%s,%s,%s,%s,%s) RETURNING id",
                           (t["id"], u["id"], exp, ip, request.headers.get("user-agent", "")[:300])).fetchone()["id"]
        audit(conn, t["id"], "auth.login", user_id=u["id"])
        p = load_principal(conn, t["id"], u["id"], sid)
        info = _tenant_info(conn, t["id"])
    token = issue_token(sid, t["id"], u["id"], exp)
    response.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=s.cookie_secure,
                        max_age=s.session_hours * 3600, path="/")
    out = {"user": _me(p), "tenant": info}
    # Browsers use only the httpOnly cookie; API clients opt in to receive a bearer token.
    if request.headers.get("x-muse-client") == "api":
        out["access_token"] = token
    return out


@router.post("/auth/logout")
def logout(response: Response, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        conn.execute("UPDATE sessions SET revoked_at=now() WHERE id=%s", (p.session_id,))
        audit(conn, p.tenant_id, "auth.logout", user_id=p.user_id)
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        return {"user": _me(p), "tenant": _tenant_info(conn, p.tenant_id)}


# ---------------- overview ----------------
@router.get("/overview")
def overview(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        counts = conn.execute(
            """SELECT (SELECT count(*) FROM users WHERE is_active) AS users,
                      (SELECT count(*) FROM departments) AS departments,
                      (SELECT count(*) FROM agents WHERE is_active) AS agents,
                      (SELECT count(*) FROM documents WHERE is_current) AS documents,
                      (SELECT count(*) FROM conversations) AS conversations""").fetchone()
        by_status = {s: 0 for s in task_svc.TRANSITIONS}
        for r in conn.execute("SELECT status, count(*) AS n FROM tasks GROUP BY status"):
            by_status[r["status"]] = r["n"]
        llm = conn.execute(
            """SELECT count(*) AS calls_24h, coalesce(sum(input_tokens+output_tokens),0) AS tokens_24h,
                      coalesce(sum(cost_usd),0)::float AS cost_usd_24h,
                      coalesce(avg(latency_ms),0)::int AS avg_latency_ms_24h
               FROM llm_calls WHERE at > now() - interval '24 hours'""").fetchone()
        audit_24h = conn.execute("SELECT count(*) AS n FROM audit_log WHERE at > now() - interval '24 hours'"
                                 ).fetchone()["n"]
        integ = conn.execute("SELECT id, name, kind, status, last_check_at FROM integrations ORDER BY name").fetchall()
        generated = conn.execute("SELECT now() AS n").fetchone()["n"]
    return {"generated_at": generated, "counts": counts, "tasks_by_status": by_status,
            "audit_events_24h": audit_24h, "llm": llm, "integrations": integ}


# ---------------- users / departments / roles ----------------
class UserIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(min_length=10, max_length=200)
    department_id: UUID | None = None
    roles: list[str] = Field(default_factory=list)


@router.get("/users")
def list_users(p: Principal = Depends(require("users.read"))):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute(
            """SELECT u.id, u.name, u.email, u.department_id, u.is_active, u.created_at,
                      coalesce(array_agg(r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles
               FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN roles r ON r.id=ur.role_id
               GROUP BY u.id ORDER BY u.name""").fetchall()


@router.post("/users", status_code=201)
def create_user(body: UserIn, p: Principal = Depends(require("users.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        roles = conn.execute("SELECT id, name, permissions FROM roles WHERE name = ANY(%s)", (body.roles,)).fetchall()
        if len(roles) != len(set(body.roles)):
            raise HTTPException(422, "perfil inexistente")
        # Privilege-escalation guard: you cannot grant permissions you do not hold.
        granted = {x for r in roles for x in r["permissions"]}
        if not granted <= p.permissions:
            raise HTTPException(403, "não é possível conceder permissões que você não possui")
        if conn.execute("SELECT 1 FROM users WHERE email=%s", (body.email.lower(),)).fetchone():
            raise HTTPException(409, "e-mail já cadastrado")
        u = conn.execute("INSERT INTO users (tenant_id, email, name, password_hash, department_id) "
                         "VALUES (%s,%s,%s,%s,%s) RETURNING id",
                         (p.tenant_id, body.email.lower(), body.name, hash_password(body.password),
                          body.department_id)).fetchone()
        for r in roles:
            conn.execute("INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES (%s,%s,%s)",
                         (p.tenant_id, u["id"], r["id"]))
        audit(conn, p.tenant_id, "user.create", user_id=p.user_id, resource=f"user:{u['id']}",
              details={"email": body.email.lower(), "roles": body.roles})
    return {"id": str(u["id"])}


class DeptIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=500)


@router.get("/departments")
def list_departments(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute("SELECT id, name, description, manager_user_id FROM departments ORDER BY name").fetchall()


@router.post("/departments", status_code=201)
def create_department(body: DeptIn, p: Principal = Depends(require("departments.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        if conn.execute("SELECT 1 FROM departments WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "departamento já existe")
        d = conn.execute("INSERT INTO departments (tenant_id, name, description) VALUES (%s,%s,%s) RETURNING id",
                         (p.tenant_id, body.name, body.description)).fetchone()
        audit(conn, p.tenant_id, "department.create", user_id=p.user_id, resource=f"department:{d['id']}")
    return {"id": str(d["id"])}


@router.get("/roles")
def list_roles(p: Principal = Depends(require("users.read"))):
    with tenant_tx(p.tenant_id) as conn:
        rows = conn.execute("SELECT id, name, description, permissions FROM roles ORDER BY name").fetchall()
    return [{**r, "permission_labels": {x: PERMISSIONS.get(x, x) for x in r["permissions"]}} for r in rows]


# ---------------- agents ----------------
@router.get("/agents")
def list_agents(p: Principal = Depends(require("agents.read"))):
    with tenant_tx(p.tenant_id) as conn:
        t = conn.execute("SELECT ai_config FROM tenants WHERE id=%s", (p.tenant_id,)).fetchone()
        rows = conn.execute("SELECT id, name, kind, department_id, autonomy_level, tools, provider, model, "
                            "is_active FROM agents ORDER BY kind, name").fetchall()
    default_provider = (t["ai_config"] or {}).get("provider") or get_settings().default_provider
    return [{**r, "provider": r["provider"] or default_provider, "model": r["model"] or "(padrão)"} for r in rows]


# ---------------- assistant ----------------
class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    conversation_id: UUID | None = None
    agent_id: UUID | None = None


@router.post("/assistant/chat")
def chat(body: ChatIn, p: Principal = Depends(require("assistant.use"))):
    if not limiter.allow(f"chat:{p.user_id}", get_settings().chat_rate_limit_per_minute):
        raise HTTPException(429, "limite de mensagens por minuto excedido")
    try:
        r = executor.run_turn(p, body.message, str(body.conversation_id) if body.conversation_id else None,
                              str(body.agent_id) if body.agent_id else None)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except PermissionError as e:
        with tenant_tx(p.tenant_id) as conn:
            audit(conn, p.tenant_id, "assistant.denied", outcome="denied", user_id=p.user_id, details={"error": str(e)})
        raise HTTPException(403, str(e))
    return {"conversation_id": r.conversation_id, "message_id": r.message_id, "reply": r.reply,
            "tool_calls": r.tool_calls, "provider": r.provider, "model": r.model,
            "usage": {"input_tokens": r.input_tokens, "output_tokens": r.output_tokens, "cost_usd": r.cost_usd},
            "latency_ms": r.latency_ms, "pending_approvals": r.pending_approvals}


@router.get("/assistant/conversations")
def conversations(p: Principal = Depends(require("assistant.use"))):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute("SELECT id, title, agent_id, updated_at FROM conversations WHERE user_id=%s "
                            "ORDER BY updated_at DESC LIMIT 100", (p.user_id,)).fetchall()


@router.get("/assistant/conversations/{cid}/messages")
def conversation_messages(cid: UUID, p: Principal = Depends(require("assistant.use"))):
    with tenant_tx(p.tenant_id) as conn:
        if not conn.execute("SELECT 1 FROM conversations WHERE id=%s AND user_id=%s", (cid, p.user_id)).fetchone():
            raise HTTPException(404, "conversa não encontrada")
        return conn.execute("SELECT id, role, content, tool_calls, created_at FROM messages "
                            "WHERE conversation_id=%s ORDER BY created_at", (cid,)).fetchall()


# ---------------- tasks ----------------
TASK_COLS = ("id, title, status, autonomy_level, requested_by, assigned_agent_id, department_id, action, "
             "created_at, updated_at, result, error")


@router.get("/tasks")
def list_tasks(status: str | None = None, p: Principal = Depends(require("tasks.read"))):
    sql, args = f"SELECT {TASK_COLS} FROM tasks WHERE true", []
    if not p.can("tasks.read_all"):
        sql += " AND (requested_by=%s OR assignee_user_id=%s OR department_id=%s)"
        args += [p.user_id, p.user_id, p.department_id]
    if status:
        sql += " AND status=%s"
        args.append(status)
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute(sql + " ORDER BY created_at DESC LIMIT 200", args).fetchall()


@router.post("/tasks/{tid}/approve")
def approve_task(tid: UUID, p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        task = conn.execute("SELECT * FROM tasks WHERE id=%s FOR UPDATE", (tid,)).fetchone()
        if not task:
            raise HTTPException(404, "tarefa não encontrada")
        visible = p.can("tasks.read_all") or p.user_id in (task["requested_by"], task["assignee_user_id"]) \
            or (task["department_id"] is not None and task["department_id"] == p.department_id)
        if not visible:
            raise HTTPException(404, "tarefa não encontrada")
        if task["status"] != "waiting_approval":
            raise HTTPException(409, f"tarefa em status {task['status']}")
        needed = approval_permission(task["autonomy_level"]) or "tasks.approve"
        deny = None
        if not p.can(needed):
            deny = f"permissão necessária: {needed}"
        elif task["requested_by"] == p.user_id and task["autonomy_level"] >= 4:
            deny = "operações críticas exigem aprovação de outra pessoa"
        if deny:
            audit(conn, p.tenant_id, "task.approve", outcome="denied", user_id=p.user_id, resource=f"task:{tid}",
                  details={"reason": deny})
        else:
            task_svc.transition(conn, tid, "running", actor=f"user:{p.user_id}", note="approved", approved_by=p.user_id)
            audit(conn, p.tenant_id, "task.approve", user_id=p.user_id, resource=f"task:{tid}",
                  details={"action": task["action"]})
    if deny:
        raise HTTPException(403, deny)
    # Execute in its own transaction so a failure is recorded as `failed`, not rolled back.
    try:
        with tenant_tx(p.tenant_id) as conn:
            result = executor.execute_approved(conn, p, task)
            row = task_svc.transition(conn, tid, "completed", actor=f"user:{p.user_id}", result=result)
    except Exception as e:  # noqa: BLE001
        with tenant_tx(p.tenant_id) as conn:
            row = task_svc.transition(conn, tid, "failed", actor="system", error=str(e)[:500])
            audit(conn, p.tenant_id, "task.execute", outcome="error", user_id=p.user_id, resource=f"task:{tid}",
                  details={"error": str(e)[:300]})
    return {k: row[k] for k in ("id", "status", "result", "error")}


@router.post("/tasks/{tid}/cancel")
def cancel_task(tid: UUID, p: Principal = Depends(require("tasks.read"))):
    with tenant_tx(p.tenant_id) as conn:
        task = conn.execute("SELECT requested_by, assignee_user_id, department_id FROM tasks WHERE id=%s",
                            (tid,)).fetchone()
        if task and not (p.can("tasks.read_all") or p.user_id in (task["requested_by"], task["assignee_user_id"])
                         or (task["department_id"] is not None and task["department_id"] == p.department_id)):
            task = None
        if not task:
            raise HTTPException(404, "tarefa não encontrada")
        if task["requested_by"] != p.user_id and not p.can("tasks.approve"):
            raise HTTPException(403, "sem permissão para cancelar")
        try:
            row = task_svc.transition(conn, tid, "cancelled", actor=f"user:{p.user_id}")
        except task_svc.InvalidTransition as e:
            raise HTTPException(409, str(e))
        audit(conn, p.tenant_id, "task.cancel", user_id=p.user_id, resource=f"task:{tid}")
    return {"id": row["id"], "status": row["status"]}


# ---------------- memory ----------------
class DocIn(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    content: str = Field(min_length=1, max_length=200_000)
    department_id: UUID | None = None
    visibility: Literal["tenant", "department", "restricted"] = "tenant"
    source: str = Field(default="manual", max_length=200)


@router.get("/memory/documents")
def documents(p: Principal = Depends(require("memory.read"))):
    with tenant_tx(p.tenant_id) as conn:
        return memory.list_documents(conn, p)


@router.post("/memory/documents", status_code=201)
def add_document(body: DocIn, p: Principal = Depends(require("memory.write"))):
    dept = body.department_id or (p.department_id if body.visibility == "department" else None)
    if body.visibility == "department" and not dept:
        raise HTTPException(422, "documento departamental exige departamento")
    if dept and dept != p.department_id and not p.can("memory.read_all"):
        raise HTTPException(403, "não é possível publicar em outro departamento")
    try:
        r = _write_document(p, body, dept)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    return {**r, "id": str(r["id"])}


def _write_document(p: Principal, body, dept) -> dict:
    with tenant_tx(p.tenant_id) as conn:
        r = memory.upsert_document(conn, p, title=body.title, content=body.content, department_id=dept,
                                   visibility=body.visibility, source=body.source,
                                   allowed_user_ids=[p.user_id] if body.visibility == "restricted" else None)
        audit(conn, p.tenant_id, "memory.write", user_id=p.user_id, resource=f"document:{r['id']}",
              details={"title": body.title, "deduplicated": r["deduplicated"], "version": r["version"]})
    return r


@router.get("/memory/search")
def search_memory(q: str, p: Principal = Depends(require("memory.read"))):
    if not 1 <= len(q) <= 300:
        raise HTTPException(422, "consulta inválida")
    with tenant_tx(p.tenant_id) as conn:
        return memory.search(conn, p, q, limit=10)


# ---------------- integrations ----------------
INTEG_COLS = "id, name, kind, status, enabled, last_check_at, last_error"


@router.get("/integrations")
def integrations(p: Principal = Depends(require("integrations.read"))):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute(f"SELECT {INTEG_COLS} FROM integrations ORDER BY name").fetchall()


@router.post("/integrations/{iid}/health")
def integration_health(iid: UUID, p: Principal = Depends(require("integrations.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        row = conn.execute("SELECT * FROM integrations WHERE id=%s", (iid,)).fetchone()
        if not row:
            raise HTTPException(404, "integração não encontrada")
        try:
            h = build(row).health()
            status, err = h.status, h.error
        except Exception as e:  # noqa: BLE001
            status, err = "down", str(e)[:300]
        out = conn.execute(f"UPDATE integrations SET status=%s, last_error=%s, last_check_at=now() WHERE id=%s "
                           f"RETURNING {INTEG_COLS}", (status, err, iid)).fetchone()
        audit(conn, p.tenant_id, "integration.health", user_id=p.user_id, resource=f"integration:{iid}",
              details={"status": status})
    return out


# ---------------- notifications ----------------
@router.get("/notifications")
def notifications(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute("SELECT id, channel, priority, title, body, status, created_at, sent_at FROM notifications "
                            "WHERE recipient_user_id=%s ORDER BY created_at DESC LIMIT 100", (p.user_id,)).fetchall()


# ---------------- audit ----------------
@router.get("/audit")
def audit_log(limit: int = 100, p: Principal = Depends(require("audit.read"))):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute(
            """SELECT a.id, a.at, a.actor_user_id, u.name AS actor_name, a.actor_type, a.action, a.resource,
                      a.outcome, a.details
               FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
               ORDER BY a.at DESC LIMIT %s""", (max(1, min(limit, 500)),)).fetchall()


# ---------------- settings / white label ----------------
class BrandingIn(BaseModel):
    assistant_name: str = Field(min_length=1, max_length=40)
    company_name: str = Field(min_length=1, max_length=120)
    logo_url: str | None = Field(default=None, max_length=500)
    primary_color: str
    accent_color: str
    theme: Literal["dark", "light"] = "dark"
    locale: str = Field(default="pt-BR", max_length=10)
    timezone: str = Field(default="America/Sao_Paulo", max_length=60)

    @field_validator("primary_color", "accent_color")
    @classmethod
    def _hex(cls, v: str) -> str:
        if not HEX.match(v):
            raise ValueError("cor deve estar no formato #RRGGBB")
        return v

    @field_validator("logo_url")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        if v and not (v.startswith("https://") or (v.startswith("/") and not v.startswith("//"))):
            raise ValueError("logo_url deve ser https:// ou caminho relativo")
        return v

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        from zoneinfo import ZoneInfo
        ZoneInfo(v)
        return v


@router.get("/settings/branding")
def get_branding(p: Principal = Depends(current_principal)):
    with tenant_tx(p.tenant_id) as conn:
        t = conn.execute("SELECT name, branding, locale, timezone FROM tenants WHERE id=%s", (p.tenant_id,)).fetchone()
    return {**t["branding"], "company_name": t["branding"].get("company_name") or t["name"],
            "locale": t["locale"], "timezone": t["timezone"]}


@router.put("/settings/branding")
def put_branding(body: BrandingIn, p: Principal = Depends(require("settings.manage"))):
    data = body.model_dump()
    locale, tz = data.pop("locale"), data.pop("timezone")
    with tenant_tx(p.tenant_id) as conn:
        conn.execute("UPDATE tenants SET branding=%s, locale=%s, timezone=%s WHERE id=%s",
                     (json.dumps(data), locale, tz, p.tenant_id))
        audit(conn, p.tenant_id, "settings.branding", user_id=p.user_id, details=data)
    return {**data, "locale": locale, "timezone": tz}
