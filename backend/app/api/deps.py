"""Request authentication and authorization dependencies."""
from collections.abc import Callable
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request

from app.core.config import get_settings
from app.core.db import tenant_tx
from app.core.ratelimit import limiter
from app.core.security import decode_token
from app.services.context import Principal

COOKIE = "muse_session"


def _token(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.cookies.get(COOKIE)


def load_principal(conn, tenant_id, user_id, session_id=None) -> Principal | None:
    u = conn.execute(
        """SELECT u.id, u.name, u.email, u.department_id, u.is_active,
                  coalesce(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles,
                  coalesce(array_agg(DISTINCT p) FILTER (WHERE p IS NOT NULL), '{}') AS permissions
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
           LEFT JOIN LATERAL unnest(r.permissions) p ON true
           WHERE u.id = %s GROUP BY u.id""", (user_id,)).fetchone()
    if not u or not u["is_active"]:
        return None
    return Principal(tenant_id=UUID(str(tenant_id)), user_id=u["id"], name=u["name"], email=u["email"],
                     department_id=u["department_id"], roles=tuple(sorted(u["roles"])),
                     permissions=frozenset(u["permissions"]), session_id=session_id)


def current_principal(request: Request) -> Principal:
    token = _token(request)
    if not token:
        raise HTTPException(401, "não autenticado")
    try:
        claims = decode_token(token)
    except jwt.PyJWTError:
        raise HTTPException(401, "sessão inválida")
    with tenant_tx(claims["tid"]) as conn:
        s = conn.execute("SELECT id FROM sessions WHERE id=%s AND user_id=%s AND revoked_at IS NULL "
                         "AND expires_at > now()", (claims["sid"], claims["sub"])).fetchone()
        if not s:
            raise HTTPException(401, "sessão expirada ou revogada")
        p = load_principal(conn, claims["tid"], claims["sub"], UUID(claims["sid"]))
    if p is None:
        raise HTTPException(401, "usuário inativo")
    if not limiter.allow(f"user:{p.user_id}", get_settings().rate_limit_per_minute):
        raise HTTPException(429, "limite de requisições excedido")
    request.state.principal = p
    return p


def require(*perms: str) -> Callable[..., Principal]:
    """Dependency: the principal must hold ALL listed permissions. Denials are audited."""
    def dep(p: Principal = Depends(current_principal), request: Request = None) -> Principal:  # type: ignore[assignment]
        missing = [x for x in perms if not p.can(x)]
        if missing:
            from app.core.audit import audit
            with tenant_tx(p.tenant_id) as conn:
                audit(conn, p.tenant_id, "authz.denied", outcome="denied", user_id=p.user_id,
                      resource=str(request.url.path) if request else "", details={"missing": missing})
            raise HTTPException(403, f"permissão necessária: {', '.join(missing)}")
        return p
    return dep
