"""Integration management: CRUD, write-only encrypted credentials, health, MCP tool catalog."""
import json
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.connectors.registry import CONNECTOR_TYPES, build
from app.core.audit import audit
from app.core.db import tenant_tx
from app.core.security import encrypt_secret
from app.services.context import Principal

from .deps import require

router = APIRouter(prefix="/api/integrations")
COLS = ("id, name, kind, status, enabled, config, last_check_at, last_error, secret_set_at, "
        "(secret_enc IS NOT NULL) AS has_secret")


def _row(conn, iid) -> dict:
    row = conn.execute("SELECT * FROM integrations WHERE id=%s", (iid,)).fetchone()
    if not row:
        raise HTTPException(404, "integração não encontrada")
    return row


def _public(conn, iid) -> dict:
    return conn.execute(f"SELECT {COLS} FROM integrations WHERE id=%s", (iid,)).fetchone()


def _validate(kind: str, config: dict) -> dict:
    cls = CONNECTOR_TYPES.get(kind)
    if cls is None:
        raise HTTPException(422, f"tipo de integração desconhecido: {kind}")
    try:
        return cls.validate_config(config)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


def _capabilities(row: dict) -> list[dict]:
    if row["kind"] == "mcp":
        return [{"name": t["name"], "level": t.get("level", 3), "description": t.get("description", ""),
                 "enabled": bool(t.get("enabled"))} for t in (row["config"] or {}).get("tools", [])]
    try:
        caps = build(row).list_capabilities()
    except Exception:  # noqa: BLE001  e.g. missing credentials key
        return []
    return [{"name": c.name, "level": c.level, "description": c.description, "enabled": True} for c in caps.values()]


@router.get("/types")
def types(p: Principal = Depends(require("integrations.read"))):
    return [cls.describe() for cls in CONNECTOR_TYPES.values()]


@router.get("")
def list_integrations(p: Principal = Depends(require("integrations.read"))):
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute(f"SELECT {COLS} FROM integrations ORDER BY name").fetchall()


@router.get("/{iid}")
def get_integration(iid: UUID, p: Principal = Depends(require("integrations.read"))):
    with tenant_tx(p.tenant_id) as conn:
        row = _row(conn, iid)
        return {**_public(conn, iid), "capabilities": _capabilities(row)}


class IntegrationIn(BaseModel):
    kind: str = Field(min_length=2, max_length=40)
    name: str = Field(min_length=2, max_length=80)
    config: dict = Field(default_factory=dict)


@router.post("", status_code=201)
def create_integration(body: IntegrationIn, p: Principal = Depends(require("integrations.manage"))):
    # The MCP tool catalog only enters through sync-tools (new tools start disabled at level 3).
    config = _validate(body.kind, {k: v for k, v in body.config.items() if k != "tools"})
    with tenant_tx(p.tenant_id) as conn:
        if conn.execute("SELECT 1 FROM integrations WHERE name=%s", (body.name,)).fetchone():
            raise HTTPException(409, "já existe uma integração com este nome")
        row = conn.execute("INSERT INTO integrations (tenant_id, kind, name, config, status) "
                           "VALUES (%s,%s,%s,%s,'unconfigured') RETURNING id",
                           (p.tenant_id, body.kind, body.name, json.dumps(config))).fetchone()
        audit(conn, p.tenant_id, "integration.create", user_id=p.user_id, resource=f"integration:{row['id']}",
              details={"kind": body.kind, "name": body.name})
        return _public(conn, row["id"])


class IntegrationPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    config: dict | None = None
    enabled: bool | None = None


@router.patch("/{iid}")
def patch_integration(iid: UUID, body: IntegrationPatch, p: Principal = Depends(require("integrations.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        row = _row(conn, iid)
        config = row["config"]
        if body.config is not None:
            # The MCP tool catalog is managed through /tools endpoints, never overwritten by a config edit.
            new = {k: v for k, v in body.config.items() if k != "tools"}
            if row["kind"] == "mcp" and "tools" in (row["config"] or {}):
                old = row["config"]
                # A different server must be re-synced and re-approved: disable every tool on URL change.
                new["tools"] = old["tools"] if new.get("url") == old.get("url") else \
                    [{**t, "enabled": False} for t in old["tools"]]
            config = _validate(row["kind"], new)
        conn.execute("UPDATE integrations SET name=coalesce(%s,name), enabled=coalesce(%s,enabled), config=%s "
                     "WHERE id=%s", (body.name, body.enabled, json.dumps(config), iid))
        audit(conn, p.tenant_id, "integration.update", user_id=p.user_id, resource=f"integration:{iid}",
              details={"fields": sorted(body.model_dump(exclude_none=True))})
        return _public(conn, iid)


class SecretIn(BaseModel):
    secret: str = Field(min_length=1, max_length=20_000)


@router.put("/{iid}/credentials")
def set_credentials(iid: UUID, body: SecretIn, p: Principal = Depends(require("integrations.manage"))):
    try:
        enc = encrypt_secret(body.secret)
    except RuntimeError as e:
        raise HTTPException(503, str(e)) from None
    with tenant_tx(p.tenant_id) as conn:
        _row(conn, iid)
        r = conn.execute("UPDATE integrations SET secret_enc=%s, secret_set_at=now(), status='unknown' WHERE id=%s "
                         "RETURNING secret_set_at", (enc, iid)).fetchone()
        audit(conn, p.tenant_id, "integration.credentials_set", user_id=p.user_id, resource=f"integration:{iid}")
    return {"has_secret": True, "secret_set_at": r["secret_set_at"]}


@router.post("/{iid}/health")
def health(iid: UUID, p: Principal = Depends(require("integrations.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        row = _row(conn, iid)
        try:
            h = build(row).health()
            status, err = h.status, h.error
        except Exception as e:  # noqa: BLE001
            status, err = "down", str(e)[:300]
        conn.execute("UPDATE integrations SET status=%s, last_error=%s, last_check_at=now() WHERE id=%s",
                     (status, err, iid))
        audit(conn, p.tenant_id, "integration.health", user_id=p.user_id, resource=f"integration:{iid}",
              details={"status": status})
        return _public(conn, iid)


@router.post("/{iid}/sync-tools")
def sync_tools(iid: UUID, p: Principal = Depends(require("integrations.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        row = _row(conn, iid)
    if row["kind"] != "mcp":
        raise HTTPException(409, "somente integrações MCP")
    connector = build(row)
    try:
        catalog = connector.fetch_tools()
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"falha ao sincronizar: {str(e)[:200]}") from None
    merged = type(connector).merge_catalog((row["config"] or {}).get("tools", []), catalog)
    with tenant_tx(p.tenant_id) as conn:
        conn.execute("UPDATE integrations SET config = jsonb_set(config, '{tools}', %s::jsonb) WHERE id=%s",
                     (json.dumps(merged), iid))
        audit(conn, p.tenant_id, "integration.sync_tools", user_id=p.user_id, resource=f"integration:{iid}",
              details={"tools": len(merged)})
        return _capabilities(_row(conn, iid))


class ToolPatch(BaseModel):
    enabled: bool | None = None
    level: int | None = Field(default=None, ge=1, le=4)


@router.patch("/{iid}/tools/{tool_name}")
def patch_tool(iid: UUID, tool_name: str, body: ToolPatch, p: Principal = Depends(require("integrations.manage"))):
    with tenant_tx(p.tenant_id) as conn:
        row = _row(conn, iid)
        if row["kind"] != "mcp":
            raise HTTPException(409, "somente integrações MCP")
        tools = (row["config"] or {}).get("tools", [])
        tool = next((t for t in tools if t["name"] == tool_name), None)
        if tool is None:
            raise HTTPException(404, "ferramenta não encontrada")
        if body.enabled is not None:
            tool["enabled"] = body.enabled
        if body.level is not None:
            tool["level"] = body.level
        conn.execute("UPDATE integrations SET config = jsonb_set(config, '{tools}', %s::jsonb) WHERE id=%s",
                     (json.dumps(tools), iid))
        audit(conn, p.tenant_id, "integration.tool_policy", user_id=p.user_id, resource=f"integration:{iid}",
              details={"tool": tool_name, "enabled": tool.get("enabled"), "level": tool.get("level")})
    return {"name": tool["name"], "level": tool.get("level", 3), "description": tool.get("description", ""),
            "enabled": bool(tool.get("enabled"))}
