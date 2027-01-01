"""Tenant administration (Phase 6): invites, user editing, custom roles, agents, custom domains,
onboarding checklist, and the public invite/branding-by-host endpoints."""
from __future__ import annotations

import re
import secrets
from typing import Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.ai.tools import REGISTRY
from app.api.deps import current_principal, require
from app.core.audit import audit
from app.core.db import tenant_tx
from app.core.dns_txt import DNSError, lookup_txt
from app.core.netinfo import client_ip
from app.core.permissions import PERMISSIONS
from app.core.ratelimit import limiter
from app.core.security import hash_password, token_hash
from app.services.context import Principal
from app.services.invites import create_invite
from app.services.provisioning import DEFAULT_BRANDING

router = APIRouter(prefix="/api", tags=["admin"])


def _ip(request: Request) -> str:
    return client_ip(request)


# ---------------- invites (public) ----------------
def _invite_ctx(token: str) -> tuple:
    if not 20 <= len(token) <= 100:
        raise HTTPException(404, "convite inválido ou expirado")
    h = token_hash(token)
    with tenant_tx(None) as conn:
        tid = conn.execute("SELECT mascote_resolve_invite(%s) AS t", (h,)).fetchone()["t"]
    if not tid:
        raise HTTPException(404, "convite inválido ou expirado")
    return tid, h


class InviteTokenIn(BaseModel):
    token: str = Field(min_length=20, max_length=100)


# The token travels in the body, never in the URL path, so proxies/access logs do not record it.
@router.post("/public/invites/lookup")
def get_invite(body: InviteTokenIn, request: Request):
    token = body.token
    if not limiter.allow(f"invite:{_ip(request)}", 30):
        raise HTTPException(429, "muitas requisições")
    tid, h = _invite_ctx(token)
    with tenant_tx(tid) as conn:
        r = conn.execute("SELECT i.expires_at, u.name, u.email, t.name AS tname, t.branding FROM user_invites i "
                         "JOIN users u ON u.id=i.user_id JOIN tenants t ON t.id=i.tenant_id "
                         "WHERE i.token_hash=%s", (h,)).fetchone()
    b = r["branding"] or {}
    return {"company_name": b.get("company_name") or r["tname"], "assistant_name": b.get("assistant_name"),
            "primary_color": b.get("primary_color"), "accent_color": b.get("accent_color"),
            "logo_url": b.get("logo_url"), "name": r["name"], "email": r["email"], "expires_at": r["expires_at"]}


class AcceptIn(BaseModel):
    token: str = Field(min_length=20, max_length=100)
    password: str = Field(min_length=10, max_length=200)


@router.post("/public/invites/accept")
def accept_invite(body: AcceptIn, request: Request):
    token = body.token
    if not limiter.allow(f"invite:{_ip(request)}", 30):
        raise HTTPException(429, "muitas requisições")
    tid, h = _invite_ctx(token)
    with tenant_tx(tid) as conn:
        inv = conn.execute("SELECT * FROM user_invites WHERE token_hash=%s AND accepted_at IS NULL AND "
                           "revoked_at IS NULL AND expires_at > now() FOR UPDATE", (h,)).fetchone()
        if not inv:
            raise HTTPException(404, "convite inválido ou expirado")
        conn.execute("UPDATE users SET password_hash=%s, activated_at=coalesce(activated_at, now()), "
                     "failed_logins=0, locked_until=NULL WHERE id=%s", (hash_password(body.password), inv["user_id"]))
        conn.execute("UPDATE user_invites SET accepted_at=now() WHERE id=%s", (inv["id"],))
        slug = conn.execute("SELECT slug FROM tenants WHERE id=%s", (tid,)).fetchone()["slug"]
        audit(conn, tid, "user.invite_accepted", user_id=inv["user_id"], resource=f"user:{inv['user_id']}",
              details={"ip": _ip(request)})
    return {"ok": True, "tenant_slug": slug}


@router.get("/public/branding")
def branding_by_host(request: Request, host: str = ""):
    if not limiter.allow(f"branding:{_ip(request)}", 60):
        raise HTTPException(429, "muitas requisições")
    host = host.strip().lower().rstrip(".")
    if not host or len(host) > 253:
        raise HTTPException(404, "domínio não configurado")
    with tenant_tx(None) as conn:
        t = conn.execute("SELECT * FROM mascote_resolve_tenant_by_host(%s)", (host,)).fetchone()
    if not t:
        raise HTTPException(404, "domínio não configurado")
    return {**t["branding"], "company_name": t["branding"].get("company_name") or t["name"], "tenant_slug": t["slug"]}


# ---------------- users ----------------
@router.post("/users/{uid}/invite")
def reinvite(uid: UUID, p: Principal = Depends(require("users.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        u = conn.execute("SELECT id, activated_at, is_active FROM users WHERE id=%s", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "usuário não encontrado")
        if u["activated_at"] is not None or not u["is_active"]:
            raise HTTPException(409, "convites só podem ser gerados para usuários ainda não ativados")
        _guard_target(conn, p, uid)
        url, exp = create_invite(conn, p.tenant_id, uid, created_by=p.user_id)
        audit(conn, p.tenant_id, "user.invite", user_id=p.user_id, resource=f"user:{uid}")
    return {"invite_url": url, "expires_at": exp}


class UserPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    job_title: str | None = Field(None, max_length=120)
    department_id: UUID | None = None
    roles: list[str] | None = Field(None, max_length=10)
    is_active: bool | None = None


def _active_owners(conn) -> set:
    # Only owners who can actually sign in count: a pending invite is not an owner yet.
    return {r["id"] for r in conn.execute(
        "SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id "
        "WHERE r.name='owner' AND r.is_system AND u.is_active AND u.activated_at IS NOT NULL").fetchall()}


def _guard_target(conn, p: Principal, uid) -> None:
    """You can only act on someone whose access you could have granted yourself."""
    held = {x for r in conn.execute("SELECT r.permissions FROM user_roles ur JOIN roles r ON r.id=ur.role_id "
                                    "WHERE ur.user_id=%s", (uid,)).fetchall() for x in r["permissions"]}
    if not held <= p.permissions:
        raise HTTPException(403, "este usuário tem permissões que você não possui")


@router.patch("/users/{uid}")
def patch_user(uid: UUID, body: UserPatch, p: Principal = Depends(require("users.manage"))):
    data = body.model_dump(exclude_unset=True)
    with tenant_tx(p.tenant_id) as conn:
        u = conn.execute("SELECT * FROM users WHERE id=%s FOR UPDATE", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "usuário não encontrado")
        _guard_target(conn, p, uid)
        if "department_id" in data and data["department_id"] is not None and not conn.execute(
                "SELECT 1 FROM departments WHERE id=%s", (data["department_id"],)).fetchone():
            raise HTTPException(422, "departamento inexistente")
        owners_before = _active_owners(conn)
        if data.get("is_active") is False and uid == p.user_id:
            raise HTTPException(409, "você não pode desativar a si mesmo")
        if "roles" in data:
            new = conn.execute("SELECT id, name, permissions FROM roles WHERE name = ANY(%s)", (data["roles"],)).fetchall()
            if len(new) != len(set(data["roles"])):
                raise HTTPException(422, "perfil inexistente")
            if not {x for r in new for x in r["permissions"]} <= p.permissions:
                raise HTTPException(403, "não é possível conceder permissões que você não possui")
        sets, args = [], []
        for k in ("name", "job_title", "department_id", "is_active"):
            if k in data:
                sets.append(f"{k}=%s")
                args.append(data[k])
        if sets:
            conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id=%s", (*args, uid))
        if "roles" in data:
            conn.execute("DELETE FROM user_roles WHERE user_id=%s", (uid,))
            for r in new:
                conn.execute("INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES (%s,%s,%s)",
                             (p.tenant_id, uid, r["id"]))
        if owners_before and not _active_owners(conn):
            raise HTTPException(409, "a empresa precisa de pelo menos um proprietário ativo")
        if data.get("is_active") is False:
            conn.execute("UPDATE sessions SET revoked_at=now() WHERE user_id=%s AND revoked_at IS NULL", (uid,))
            conn.execute("UPDATE user_invites SET revoked_at=now() WHERE user_id=%s AND accepted_at IS NULL "
                         "AND revoked_at IS NULL", (uid,))
        audit(conn, p.tenant_id, "user.update", user_id=p.user_id, resource=f"user:{uid}",
              details={"fields": sorted(data), **({"roles": data["roles"]} if "roles" in data else {})})
    return {"ok": True}


# ---------------- roles ----------------
ROLE_RE = re.compile(r"^[a-z0-9_-]{2,40}$")


@router.get("/permissions")
def permissions(p: Principal = Depends(require("users.read"))):
    return [{"key": k, "label": v} for k, v in PERMISSIONS.items()]


class RoleIn(BaseModel):
    name: str
    description: str = Field("", max_length=300)
    permissions: list[str] = Field(default_factory=list, max_length=len(PERMISSIONS))


class RolePatch(BaseModel):
    description: str | None = Field(None, max_length=300)
    permissions: list[str] | None = Field(None, max_length=len(PERMISSIONS))


def _check_perms(p: Principal, perms: list[str]):
    unknown = [x for x in perms if x not in PERMISSIONS]
    if unknown:
        raise HTTPException(422, f"permissões desconhecidas: {', '.join(unknown)}")
    if not set(perms) <= p.permissions:
        raise HTTPException(403, "não é possível conceder permissões que você não possui")


@router.post("/roles", status_code=201)
def create_role(body: RoleIn, p: Principal = Depends(require("roles.manage"))):
    if not ROLE_RE.match(body.name):
        raise HTTPException(422, "nome do perfil: letras minúsculas, números, _ e -, de 2 a 40 caracteres")
    _check_perms(p, body.permissions)
    with tenant_tx(p.tenant_id) as conn:
        if conn.execute("SELECT 1 FROM roles WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "já existe um perfil com esse nome")
        r = conn.execute("INSERT INTO roles (tenant_id, name, description, permissions, is_system) "
                         "VALUES (%s,%s,%s,%s,false) RETURNING id, name, description, permissions, is_system",
                         (p.tenant_id, body.name, body.description, sorted(set(body.permissions)))).fetchone()
        audit(conn, p.tenant_id, "role.create", user_id=p.user_id, resource=f"role:{r['id']}",
              details={"name": body.name, "permissions": r["permissions"]})
    return {**r, "users": 0}


@router.patch("/roles/{rid}")
def patch_role(rid: UUID, body: RolePatch, p: Principal = Depends(require("roles.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        r = conn.execute("SELECT * FROM roles WHERE id=%s FOR UPDATE", (rid,)).fetchone()
        if not r:
            raise HTTPException(404, "perfil não encontrado")
        if r["is_system"]:
            raise HTTPException(409, "perfis do sistema não podem ser alterados")
        if body.permissions is not None:
            _check_perms(p, body.permissions)
            removed = set(r["permissions"]) - set(body.permissions)
            if not removed <= p.permissions:
                raise HTTPException(403, "não é possível remover permissões que você não possui")
            conn.execute("UPDATE roles SET permissions=%s WHERE id=%s", (sorted(set(body.permissions)), rid))
        if body.description is not None:
            conn.execute("UPDATE roles SET description=%s WHERE id=%s", (body.description, rid))
        out = conn.execute("SELECT id, name, description, permissions, is_system, "
                           "(SELECT count(*) FROM user_roles ur WHERE ur.role_id=roles.id) AS users "
                           "FROM roles WHERE id=%s", (rid,)).fetchone()
        audit(conn, p.tenant_id, "role.update", user_id=p.user_id, resource=f"role:{rid}",
              details={"permissions": out["permissions"]})
    return out


# ---------------- agents ----------------
PROVIDERS = [{"name": "anthropic", "label": "Anthropic (Claude)"}, {"name": "ollama", "label": "Ollama (local)"},
             {"name": "mock", "label": "Demonstração (sem IA real)"}]
KINDS = [{"value": "executive", "label": "Assistente executivo"},
         {"value": "manager", "label": "Assistente de departamento"},
         {"value": "specialist", "label": "Especialista"}]
MODEL_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,100}$")


def _tool_catalog() -> list[dict]:
    tools = [{"name": n, "description": t.spec.description, "level": int(t.level)} for n, t in REGISTRY.items()]
    tools.append({"name": "connector:*", "description": "Todas as integrações autorizadas ao usuário "
                                                        "(consultas e ações, com aprovação quando exigida)",
                  "level": 1})
    return tools


@router.get("/agents/meta")
def agents_meta(p: Principal = Depends(require("agents.read"))):
    return {"kinds": KINDS, "tools": _tool_catalog(), "providers": PROVIDERS, "max_autonomy": 2}


class AgentIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    kind: Literal["executive", "manager", "specialist"]
    department_id: UUID | None = None
    autonomy_level: Literal[1, 2] = 1
    tools: list[str] = Field(default_factory=list, max_length=40)
    instructions: str = Field("", max_length=4000)
    provider: Literal["anthropic", "ollama", "mock"] | None = None
    model: str | None = None


class AgentPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=80)
    department_id: UUID | None = None
    autonomy_level: Literal[1, 2] | None = None
    tools: list[str] | None = Field(None, max_length=40)
    instructions: str | None = Field(None, max_length=4000)
    provider: Literal["anthropic", "ollama", "mock"] | None = None
    model: str | None = None
    is_active: bool | None = None


def _check_agent(conn, data: dict, kind: str):
    valid = {t["name"] for t in _tool_catalog()}
    bad = [t for t in data.get("tools") or [] if t not in valid]
    if bad:
        raise HTTPException(422, f"ferramentas desconhecidas: {', '.join(bad)}")
    if data.get("model") and not MODEL_RE.match(data["model"]):
        raise HTTPException(422, "modelo inválido")
    if data.get("department_id") is not None and not conn.execute(
            "SELECT 1 FROM departments WHERE id=%s", (data["department_id"],)).fetchone():
        raise HTTPException(422, "departamento inexistente")
    if kind == "manager" and not data.get("department_id"):
        raise HTTPException(422, "assistente de departamento precisa de um departamento")


def _agent_out(conn, aid) -> dict:
    return conn.execute(
        "SELECT a.id, a.name, a.kind, a.department_id, d.name AS department_name, a.autonomy_level, a.tools, "
        "a.instructions, a.provider, a.model, a.is_active, a.created_at FROM agents a "
        "LEFT JOIN departments d ON d.id=a.department_id WHERE a.id=%s", (aid,)).fetchone()


@router.post("/agents", status_code=201)
def create_agent(body: AgentIn, p: Principal = Depends(require("agents.manage"))):
    data = body.model_dump()
    with tenant_tx(p.tenant_id) as conn:
        _check_agent(conn, data, body.kind)
        if conn.execute("SELECT 1 FROM agents WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "já existe um assistente com esse nome")
        a = conn.execute(
            "INSERT INTO agents (tenant_id, name, kind, department_id, autonomy_level, tools, instructions, provider, "
            "model) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
            (p.tenant_id, body.name, body.kind, body.department_id, body.autonomy_level, sorted(set(body.tools)),
             body.instructions, body.provider, body.model)).fetchone()
        audit(conn, p.tenant_id, "agent.create", user_id=p.user_id, resource=f"agent:{a['id']}",
              details={"name": body.name, "kind": body.kind, "tools": sorted(set(body.tools)),
                       "autonomy_level": body.autonomy_level})
        return _agent_out(conn, a["id"])


@router.patch("/agents/{aid}")
def patch_agent(aid: UUID, body: AgentPatch, p: Principal = Depends(require("agents.manage"))):
    data = body.model_dump(exclude_unset=True)
    with tenant_tx(p.tenant_id) as conn:
        a = conn.execute("SELECT * FROM agents WHERE id=%s FOR UPDATE", (aid,)).fetchone()
        if not a:
            raise HTTPException(404, "assistente não encontrado")
        merged = {"department_id": a["department_id"], **data}
        _check_agent(conn, merged, a["kind"])
        if "name" in data and conn.execute("SELECT 1 FROM agents WHERE name=%s AND id<>%s",
                                           (data["name"], aid)).fetchone():
            raise HTTPException(409, "já existe um assistente com esse nome")
        if "tools" in data:
            data["tools"] = sorted(set(data["tools"]))
        if data:
            conn.execute(f"UPDATE agents SET {', '.join(f'{k}=%s' for k in data)} WHERE id=%s",
                         (*data.values(), aid))
            audit(conn, p.tenant_id, "agent.update", user_id=p.user_id, resource=f"agent:{aid}",
                  details={k: v for k, v in data.items() if k != "instructions"} |
                  ({"instructions_changed": True} if "instructions" in data else {}))
        return _agent_out(conn, aid)


# ---------------- custom domains ----------------
DOMAIN_RE = re.compile(r"^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$")
BLOCKED_SUFFIXES = (".local", ".localhost", ".internal", ".test", ".example", ".invalid", ".arpa")


def _domain_out(d: dict) -> dict:
    status = "verified" if d["verified_at"] else ("failed" if d["last_error"] else "pending")
    return {"id": d["id"], "domain": d["domain"], "status": status, "txt_name": f"_mascote-verify.{d['domain']}",
            "txt_value": d["txt_value"], "verified_at": d["verified_at"], "last_check_at": d["last_check_at"],
            "last_error": d["last_error"], "created_at": d["created_at"]}


@router.get("/settings/domains")
def list_domains(p: Principal = Depends(require("settings.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        return [_domain_out(d) for d in conn.execute(
            "SELECT * FROM tenant_domains WHERE removed_at IS NULL ORDER BY created_at").fetchall()]


class DomainIn(BaseModel):
    domain: str = Field(min_length=4, max_length=253)


@router.post("/settings/domains", status_code=201)
def add_domain(body: DomainIn, p: Principal = Depends(require("settings.manage"))):
    dom = body.domain.strip().lower().rstrip(".")
    if dom.startswith(("http://", "https://")) or not DOMAIN_RE.match(dom) or dom.endswith(BLOCKED_SUFFIXES):
        raise HTTPException(422, "domínio inválido (ex.: assistente.suaempresa.com.br)")
    with tenant_tx(p.tenant_id) as conn:
        if conn.execute("SELECT count(*) AS c FROM tenant_domains WHERE removed_at IS NULL").fetchone()["c"] >= 10:
            raise HTTPException(409, "limite de 10 domínios por empresa")
        if conn.execute("SELECT 1 FROM tenant_domains WHERE domain=%s AND removed_at IS NULL", (dom,)).fetchone():
            raise HTTPException(409, "domínio já cadastrado")
        if conn.execute("SELECT mascote_domain_taken(%s,%s) AS t", (dom, p.tenant_id)).fetchone()["t"]:
            raise HTTPException(409, "domínio indisponível")
        d = conn.execute("INSERT INTO tenant_domains (tenant_id, domain, txt_value, created_by) VALUES (%s,%s,%s,%s) "
                         "RETURNING *", (p.tenant_id, dom, f"mascote-verify={secrets.token_hex(16)}",
                                         p.user_id)).fetchone()
        audit(conn, p.tenant_id, "domain.add", user_id=p.user_id, resource=f"domain:{d['id']}", details={"domain": dom})
    return _domain_out(d)


@router.post("/settings/domains/{did}/verify")
def verify_domain(did: UUID, p: Principal = Depends(require("settings.manage"))):
    if not limiter.allow(f"domain-verify:{p.tenant_id}", 10):
        raise HTTPException(429, "aguarde antes de verificar novamente")
    with tenant_tx(p.tenant_id) as conn:
        d = conn.execute("SELECT * FROM tenant_domains WHERE id=%s AND removed_at IS NULL", (did,)).fetchone()
    if not d:
        raise HTTPException(404, "domínio não encontrado")
    if d["verified_at"]:
        return _domain_out(d)
    err = None
    try:
        found = lookup_txt(f"_mascote-verify.{d['domain']}")
        if d["txt_value"] not in found:
            err = "registro TXT não encontrado (a propagação do DNS pode levar alguns minutos)"
    except DNSError as e:
        err = str(e)[:200]
    with tenant_tx(p.tenant_id) as conn:
        if err is None and conn.execute("SELECT mascote_domain_taken(%s,%s) AS t", (d["domain"], p.tenant_id)).fetchone()["t"]:
            err = "domínio já verificado por outra empresa"
        if err is None:
            try:
                with conn.transaction():
                    conn.execute("UPDATE tenant_domains SET verified_at=now(), last_check_at=now(), "
                                 "last_error=NULL, check_failures=0 WHERE id=%s", (did,))
            except psycopg.errors.UniqueViolation:
                err = "domínio já verificado por outra empresa"
        if err is not None:
            conn.execute("UPDATE tenant_domains SET last_check_at=now(), last_error=%s WHERE id=%s", (err, did))
        audit(conn, p.tenant_id, "domain.verify", outcome="success" if err is None else "error", user_id=p.user_id,
              resource=f"domain:{did}", details={"domain": d["domain"], **({"error": err} if err else {})})
        return _domain_out(conn.execute("SELECT * FROM tenant_domains WHERE id=%s", (did,)).fetchone())


@router.post("/settings/domains/{did}/remove")
def remove_domain(did: UUID, p: Principal = Depends(require("settings.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        d = conn.execute("UPDATE tenant_domains SET removed_at=now() WHERE id=%s AND removed_at IS NULL "
                         "RETURNING domain", (did,)).fetchone()
        if not d:
            raise HTTPException(404, "domínio não encontrado")
        audit(conn, p.tenant_id, "domain.remove", user_id=p.user_id, resource=f"domain:{did}",
              details={"domain": d["domain"]})
    return {"ok": True}


# ---------------- onboarding checklist ----------------
@router.get("/onboarding")
def onboarding(p: Principal = Depends(current_principal)):
    if not (p.can("settings.manage") or p.can("users.manage")):
        raise HTTPException(403, "permissão necessária: settings.manage ou users.manage")
    with tenant_tx(p.tenant_id) as conn:
        t = conn.execute("SELECT branding FROM tenants WHERE id=%s", (p.tenant_id,)).fetchone()
        b = t["branding"] or {}
        one = lambda sql: conn.execute(sql).fetchone()["c"]  # noqa: E731
        steps = [
            ("branding", "Personalizar a identidade visual", "Nome do assistente, cores e logotipo.",
             any(b.get(k) != DEFAULT_BRANDING.get(k) for k in ("assistant_name", "primary_color", "accent_color",
                                                                "logo_url")), "/white-label", False),
            ("departments", "Criar os departamentos", "Estruture a empresa para escopo de dados e assistentes.",
             one("SELECT count(*) AS c FROM departments") > 0, "/departamentos", False),
            ("users", "Convidar a equipe", "Convide gestores e colaboradores com os perfis certos.",
             one("SELECT count(*) AS c FROM users WHERE is_active") > 1, "/usuarios", False),
            ("integration", "Conectar um sistema da empresa",
             "CRM, Monday, Google Workspace, WhatsApp ou banco de dados — com status saudável.",
             one("SELECT count(*) AS c FROM integrations WHERE enabled AND status='healthy' "
                 "AND kind <> 'demo_business'") > 0, "/integracoes", False),
            ("agent", "Configurar os assistentes", "Defina instruções, ferramentas e autonomia.",
             one("SELECT count(*) AS c FROM agents WHERE is_active AND instructions <> ''") > 0, "/agentes", False),
            ("automation", "Criar uma automação", "Rotinas, alertas e relatórios agendados.",
             one("SELECT count(*) AS c FROM automations") > 0, "/automacoes", False),
            ("indicator", "Acompanhar um indicador", "Indicadores com fonte, horário e histórico.",
             one("SELECT count(*) AS c FROM indicators") > 0, "/relatorios", False),
            ("domain", "Usar um domínio próprio", "Opcional: acesso pelo endereço da sua empresa.",
             one("SELECT count(*) AS c FROM tenant_domains WHERE verified_at IS NOT NULL AND removed_at IS NULL") > 0,
             "/white-label", True),
        ]
    out = [{"key": k, "label": lbl, "description": desc, "done": done, "href": href, "optional": opt}
           for k, lbl, desc, done, href, opt in steps]
    required = [s for s in out if not s["optional"]]
    return {"completed": sum(1 for s in required if s["done"]), "total": len(required), "steps": out}
