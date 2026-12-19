"""Builds connector instances from a tenant's integration rows."""
from psycopg import Connection

from app.core.security import decrypt_secret

from .base import Connector
from .demo_business import DemoBusinessConnector
from .google_workspace import GoogleWorkspaceConnector
from .mcp_client import McpConnector
from .postgres_sql import PostgresSqlConnector
from .rest_api import RestApiConnector
from .monday import MondayConnector
from .whatsapp_evolution import EvolutionWhatsAppConnector

CONNECTOR_TYPES: dict[str, type[Connector]] = {
    c.kind: c for c in (DemoBusinessConnector, MondayConnector, EvolutionWhatsAppConnector,
                        GoogleWorkspaceConnector, RestApiConnector, PostgresSqlConnector, McpConnector)
}


def build(row: dict, transport=None) -> Connector:
    cls = CONNECTOR_TYPES.get(row["kind"])
    if cls is None:
        raise ValueError(f"connector type not available: {row['kind']}")
    secret = decrypt_secret(row["secret_enc"]) if row.get("secret_enc") else None
    return cls(row["name"], row["config"], secret, transport=transport)


def enabled_connectors(conn: Connection, kind: str | None = None) -> list[Connector]:
    q = "SELECT * FROM integrations WHERE enabled" + (" AND kind = %s" if kind else "") + " ORDER BY name"
    return [build(r) for r in conn.execute(q, (kind,) if kind else ()).fetchall()]
