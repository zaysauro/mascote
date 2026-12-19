"""One-time invite links (owner onboarding and user invites). Only the token hash is stored."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.security import new_secret_token

INVITE_HOURS = 72


def create_invite(conn, tenant_id, user_id, *, created_by=None, operator_id=None) -> tuple[str, datetime]:
    """Revokes any open invite of the user and issues a new one. Returns (relative url, expires_at)."""
    conn.execute("UPDATE user_invites SET revoked_at=now() WHERE user_id=%s AND accepted_at IS NULL "
                 "AND revoked_at IS NULL", (user_id,))
    tok, h = new_secret_token()
    exp = datetime.now(UTC) + timedelta(hours=INVITE_HOURS)
    conn.execute("INSERT INTO user_invites (tenant_id, user_id, token_hash, expires_at, created_by, "
                 "created_by_operator) VALUES (%s,%s,%s,%s,%s,%s)",
                 (tenant_id, user_id, h, exp, created_by, operator_id))
    return f"/convite#{tok}", exp  # fragment: never sent to any server or log
