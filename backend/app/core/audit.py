"""Audit trail writer. Never pass secrets or raw credentials in `details`."""
import json
from typing import Any

from psycopg import Connection

SENSITIVE_MARKERS = ("password", "passwd", "token", "secret", "apikey", "api_key", "authorization",
                     "credential", "cookie", "private_key")


def _sensitive(key: str) -> bool:
    k = key.lower().replace("-", "_")
    return any(m in k for m in SENSITIVE_MARKERS)


def redact(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: ("***" if _sensitive(str(k)) else redact(v)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v) for v in obj]
    return obj


def audit(conn: Connection, tenant_id, action: str, *, outcome: str = "success", resource: str = "",
          actor_type: str = "user", user_id=None, agent_id=None, details: dict | None = None,
          request_id: str | None = None) -> None:
    conn.execute(
        """INSERT INTO audit_log (tenant_id, actor_type, actor_user_id, actor_agent_id, action,
                                  resource, outcome, details, request_id)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (tenant_id, actor_type, user_id, agent_id, action, resource, outcome,
         json.dumps(redact(details or {}), default=str), request_id),
    )
