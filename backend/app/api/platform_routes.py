"""Platform console API: operators of the Mascote installation onboard, suspend and reactivate tenants.
Operators are not tenant users and never read tenant business data; tenant metadata comes from
SECURITY DEFINER functions (migration 013)."""
from __future__ import annotations

import json
import re
from typing import Literal
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from app.api.routes import EmailStr
from app.core.audit import audit
from app.core.config import get_settings
from app.core.db import platform_tx, tenant_tx
from app.core.netinfo import client_ip
from app.core.ratelimit import limiter
from app.core.security import (
    burn_time,
    decode_platform_token,
    issue_platform_token,
    session_expiry,
    verify_password,
)
from app.services.invites import create_invite
from app.services.provisioning import DEFAULT_BRANDING, provision_contents

router = APIRouter(prefix="/api/platform", tags=["platform"])
COOKIE = "mascote_platform"
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
RESERVED_SLUGS = {"api", "admin", "plataforma", "platform", "www", "login", "convite", "static", "mascote"}

EXEC_TOOLS = ["get_business_metrics", "list_tasks", "search_memory", "create_task", "send_notification",
              "connector:*"]
MANAGER_TOOLS = EXEC_TOOLS


class Operator(BaseModel):
    id: UUID
    name: str
    email: str
    session_id: UUID


def _audit(op_id, action: str, tenant_id=None, outcome: str = "success", details: dict | None = None):
    with platform_tx() as conn:
        conn.execute("SELECT mascote_platform_audit(%s,%s,%s,%s,%s)",
                     (op_id, action, outcome, tenant_id, json.dumps(details or {}, default=str)))


def current_operator(request: Request) -> Operator:
    auth = request.headers.get("authorization", "")
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "não autenticado")
    try:
        claims = decode_platform_token(token)
    except jwt.PyJWTError:
        raise HTTPException(401, "sessão inválida") from None
    with platform_tx() as conn:
        o = conn.execute("SELECT * FROM mascote_platform_session_check(%s,%s)", (claims["sid"], claims["op"])).fetchone()
    if not o:
        raise HTTPException(401, "sessão expirada ou revogada")
    if not limiter.allow(f"op:{o['id']}", get_settings().rate_limit_per_minute):
        raise HTTPException(429, "limite de requisições excedido")
    return Operator(id=o["id"], name=o["name"], email=o["email"], session_id=claims["sid"])


# ---------------- auth ----------------
class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)
    totp_code: str | None = Field(None, max_length=10)


def _mfa_ok(conn, o: dict, code: str | None) -> bool:
    from app.core.security import decrypt_secret, totp_match
    try:
        secret = decrypt_secret(bytes.fromhex(o["totp_secret_enc"]))
    except Exception:  # noqa: BLE001 — undecryptable secret = no login, never a bypass
        return False
    step = totp_match(secret, code or "")
    return step is not None and conn.execute("SELECT mascote_platform_totp_use(%s,%s) AS ok",
                                             (o["id"], step)).fetchone()["ok"]


@router.post("/auth/login")
def login(body: LoginIn, request: Request, response: Response):
    ip = client_ip(request)
    email = body.email.lower()
    if not limiter.allow(f"plogin:{ip}", 10) or not limiter.allow(f"plogin:{email}", 10):
        raise HTTPException(429, "muitas tentativas; aguarde")
    s = get_settings()
    with platform_tx() as conn:
        o = conn.execute("SELECT * FROM mascote_platform_login_lookup(%s)", (email,)).fetchone()
    ok = verify_password(body.password, o["password_hash"]) if o else (burn_time() or False)
    mfa_missing = False
    if ok and o and o["is_active"] and not o["locked"]:
        if o["totp_secret_enc"]:
            if not body.totp_code:
                # Password was right: ask for the second factor without counting a failure.
                raise HTTPException(401, "informe o código de verificação do aplicativo autenticador",
                                    headers={"X-Mascote-MFA": "required"})
            with platform_tx() as conn:
                ok = _mfa_ok(conn, o, body.totp_code)
        elif s.env not in ("development", "test"):
            ok, mfa_missing = False, True
    if mfa_missing:
        _audit(o["id"], "platform.login", outcome="denied", details={"reason": "mfa_not_configured", "ip": ip})
        raise HTTPException(403, "a verificação em duas etapas é obrigatória para operadores; "
                                 "configure com scripts/create_operator.py --totp")
    if not o or not o["is_active"] or o["locked"] or not ok:
        if o and not o["locked"]:
            with platform_tx() as conn:
                conn.execute("SELECT mascote_platform_login_result(%s,false,%s,%s)",
                             (o["id"], s.login_max_failures, s.login_lock_minutes))
        _audit(o["id"] if o else None, "platform.login", outcome="denied", details={"email": email, "ip": ip})
        raise HTTPException(401, "credenciais inválidas")
    exp = session_expiry()
    with platform_tx() as conn:
        conn.execute("SELECT mascote_platform_login_result(%s,true,0,0)", (o["id"],))
        sid = conn.execute("SELECT mascote_platform_session_create(%s,%s,%s,%s) AS sid",
                           (o["id"], exp, ip, request.headers.get("user-agent", ""))).fetchone()["sid"]
    _audit(o["id"], "platform.login", details={"ip": ip})
    token = issue_platform_token(sid, o["id"], exp)
    response.set_cookie(COOKIE, token, httponly=True, samesite="strict", secure=s.cookie_secure,
                        max_age=s.session_hours * 3600, path="/")
    out = {"operator": {"id": o["id"], "name": o["name"], "email": o["email"]}}
    if request.headers.get("x-mascote-client") == "api":
        out["access_token"] = token
    return out


@router.post("/auth/logout")
def logout(response: Response, op: Operator = Depends(current_operator)):
    with platform_tx() as conn:
        conn.execute("SELECT mascote_platform_session_revoke(%s)", (op.session_id,))
    _audit(op.id, "platform.logout")
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(op: Operator = Depends(current_operator)):
    return {"id": op.id, "name": op.name, "email": op.email}


# ---------------- tenants ----------------
def _tenant(tid) -> dict:
    with platform_tx() as conn:
        for t in conn.execute("SELECT * FROM mascote_platform_tenants()").fetchall():
            if t["id"] == tid:
                return dict(t)
    raise HTTPException(404, "empresa não encontrada")


@router.get("/tenants")
def list_tenants(op: Operator = Depends(current_operator)):
    with platform_tx() as conn:
        return [dict(t) for t in conn.execute("SELECT * FROM mascote_platform_tenants()").fetchall()]


class BrandingIn(BaseModel):
    assistant_name: str = Field("Mascote", min_length=1, max_length=40)
    primary_color: str = DEFAULT_BRANDING["primary_color"]
    accent_color: str = DEFAULT_BRANDING["accent_color"]
    logo_url: str | None = Field(None, max_length=500)

    @field_validator("primary_color", "accent_color")
    @classmethod
    def _hex(cls, v: str) -> str:
        if not HEX.match(v):
            raise ValueError("cor deve estar no formato #RRGGBB")
        return v

    @field_validator("logo_url")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        if v and not v.startswith("https://"):
            raise ValueError("logo_url deve começar com https://")
        return v or None


class OwnerIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr


class TenantIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    slug: str
    locale: Literal["pt-BR", "pt-PT", "es", "es-ES", "en-US"] = "pt-BR"
    timezone: str = "America/Sao_Paulo"
    branding: BrandingIn = Field(default_factory=BrandingIn)
    departments: list[str] = Field(default_factory=list, max_length=30)
    template: Literal["padrao", "vazio"] = "padrao"
    owner: OwnerIn

    @field_validator("slug")
    @classmethod
    def _slug(cls, v: str) -> str:
        v = v.strip().lower()
        if not SLUG_RE.match(v) or v in RESERVED_SLUGS:
            raise ValueError("identificador inválido (a-z, 0-9 e hífen; 2 a 63 caracteres)")
        return v

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("fuso horário inválido") from None
        return v

    @field_validator("departments")
    @classmethod
    def _depts(cls, v: list[str]) -> list[str]:
        out = []
        for d in v:
            d = " ".join(str(d).split())
            if not 2 <= len(d) <= 80:
                raise ValueError("nome de departamento deve ter de 2 a 80 caracteres")
            if d.lower() not in {x.lower() for x in out}:
                out.append(d)
        return out


@router.post("/tenants", status_code=201)
def create_tenant(body: TenantIn, op: Operator = Depends(current_operator)):
    if not limiter.allow(f"op-create:{op.id}", 10, 3600):
        raise HTTPException(429, "limite de criação de empresas por hora atingido")
    with platform_tx() as conn:
        if conn.execute("SELECT 1 FROM mascote_resolve_tenant(%s)", (body.slug,)).fetchone() or \
                any(t["slug"] == body.slug for t in conn.execute("SELECT slug FROM mascote_platform_tenants()")):
            raise HTTPException(409, "identificador já em uso")
    branding = {**DEFAULT_BRANDING, "company_name": body.name, **body.branding.model_dump()}
    spec = {"slug": body.slug, "name": body.name, "departments": body.departments,
            "users": [{"email": body.owner.email, "name": body.owner.name, "roles": ["owner"]}]}
    if body.template == "padrao":
        spec["agents"] = [{"name": f"Assistente Executivo — {body.branding.assistant_name}", "kind": "executive",
                           "autonomy_level": 2, "tools": EXEC_TOOLS,
                           "instructions": "Apoie a diretoria com visão consolidada, sempre citando fonte e data."}]
        spec["agents"] += [{"name": f"Assistente {d}", "kind": "manager", "department": d, "autonomy_level": 2,
                            "tools": MANAGER_TOOLS,
                            "instructions": f"Apoie a gestão do departamento {d}."} for d in body.departments]
    # 1) tenant row through the definer function (mascote_app cannot insert tenants directly)
    with platform_tx() as conn:
        tid = conn.execute("SELECT mascote_platform_create_tenant(%s,%s,%s,%s,%s) AS id",
                           (body.slug, body.name, body.locale, body.timezone, json.dumps(branding))).fetchone()["id"]
    # 2) contents inside the new tenant's own RLS context, as mascote_app
    with tenant_tx(tid) as conn:
        made = provision_contents(conn, tid, spec)
        owner_id = made["users"][body.owner.email.lower()]
        url, exp = create_invite(conn, tid, owner_id, operator_id=op.id)
        audit(conn, tid, "tenant.onboarded", actor_type="system",
              details={"by_operator": str(op.id), "template": body.template})
    _audit(op.id, "tenant.create", tid, details={"slug": body.slug, "template": body.template,
                                                 "departments": len(body.departments)})
    return {"tenant": _tenant(tid), "owner_invite_url": url, "invite_expires_at": exp}


class SuspendIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


@router.post("/tenants/{tid}/suspend")
def suspend(tid: UUID, body: SuspendIn, op: Operator = Depends(current_operator)):
    with platform_tx() as conn:
        ok = conn.execute("SELECT mascote_platform_set_tenant_active(%s,false,%s) AS ok", (tid, body.reason)).fetchone()
    if not ok["ok"]:
        raise HTTPException(404, "empresa não encontrada")
    _audit(op.id, "tenant.suspend", tid, details={"reason": body.reason})
    return _tenant(tid)


@router.post("/tenants/{tid}/reactivate")
def reactivate(tid: UUID, op: Operator = Depends(current_operator)):
    with platform_tx() as conn:
        ok = conn.execute("SELECT mascote_platform_set_tenant_active(%s,true,NULL) AS ok", (tid,)).fetchone()
    if not ok["ok"]:
        raise HTTPException(404, "empresa não encontrada")
    _audit(op.id, "tenant.reactivate", tid)
    return _tenant(tid)


@router.post("/tenants/{tid}/owner-invite")
def owner_invite(tid: UUID, op: Operator = Depends(current_operator)):
    t = _tenant(tid)
    if not t["owner_pending"]:
        raise HTTPException(409, "o proprietário já ativou o acesso")
    with tenant_tx(tid) as conn:
        # Once anyone in the company has signed in, owner recovery is the company's own job: an operator
        # must never be able to mint access to an established tenant's data.
        if conn.execute("SELECT 1 FROM users WHERE activated_at IS NOT NULL LIMIT 1").fetchone():
            raise HTTPException(409, "a empresa já está em uso; a recuperação de acesso é feita pela própria empresa")
        owner = conn.execute(
            "SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id "
            "WHERE r.name='owner' AND u.activated_at IS NULL ORDER BY u.created_at LIMIT 1").fetchone()
        if not owner:
            raise HTTPException(409, "o proprietário já ativou o acesso")
        url, exp = create_invite(conn, tid, owner["id"], operator_id=op.id)
        audit(conn, tid, "user.invite", actor_type="system", resource=f"user:{owner['id']}",
              details={"by_operator": str(op.id)})
    _audit(op.id, "tenant.owner_invite", tid)
    return {"invite_url": url, "expires_at": exp}


@router.get("/audit")
def platform_audit(limit: int = 100, op: Operator = Depends(current_operator)):
    with platform_tx() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM mascote_platform_audit_list(%s)", (limit,)).fetchall()]


class ReleaseDomainIn(BaseModel):
    domain: str = Field(min_length=4, max_length=253)
    reason: str = Field(min_length=3, max_length=300)


@router.post("/domains/release")
def release_domain(body: ReleaseDomainIn, op: Operator = Depends(current_operator)):
    """Frees a verified custom domain (lost/disputed ownership) so its real owner can verify it."""
    dom = body.domain.strip().lower().rstrip(".")
    with platform_tx() as conn:
        tid = conn.execute("SELECT mascote_platform_release_domain(%s) AS t", (dom,)).fetchone()["t"]
    if not tid:
        raise HTTPException(404, "nenhum domínio verificado com esse nome")
    _audit(op.id, "domain.release", tid, details={"domain": dom, "reason": body.reason})
    return {"ok": True, "tenant_id": tid}
