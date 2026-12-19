"""Permission-checked, read-only access to a tenant integration capability (level 1 only).
Shared by automation conditions and BI indicators. Must be called inside the tenant's RLS context."""
from __future__ import annotations

from app.services.context import Principal

from .base import ConnectorError, ConnectorResult


def read_capability(conn, p: Principal, integration_id, capability: str, params: dict | None) -> ConnectorResult:
    from .registry import build
    if not p.can("integrations.query"):
        raise PermissionError("permissão necessária: integrations.query")
    params = dict(params or {})
    if capability == "metrics" and not p.can("metrics.read_all"):
        # Same department scope the assistant's metrics tool enforces.
        own = conn.execute("SELECT name FROM departments WHERE id=%s", (p.department_id,)).fetchone() \
            if p.department_id else None
        if not own:
            raise PermissionError("usuário sem departamento para escopo de indicadores")
        if params.get("department") and str(params["department"]).lower() != own["name"].lower():
            raise PermissionError("indicadores de outro departamento não autorizados")
        params["department"] = own["name"]
    row = conn.execute("SELECT * FROM integrations WHERE id=%s AND enabled", (integration_id,)).fetchone()
    if not row:
        raise ConnectorError("integração indisponível ou desabilitada")
    allowed = (row["config"] or {}).get("allowed_departments") or []
    if allowed and not p.can("metrics.read_all"):
        dept = conn.execute("SELECT name FROM departments WHERE id=%s", (p.department_id,)).fetchone() \
            if p.department_id else None
        if not dept or dept["name"] not in allowed:
            raise PermissionError("integração restrita a outros departamentos")
    connector = build(row)
    cap = connector.list_capabilities().get(capability or "")
    if cap is None or cap.level > 1:
        raise PermissionError("somente capacidades de leitura (nível 1) podem ser usadas aqui")
    return connector.call(cap.name, params)


def get_path(data, path: str):
    cur = data
    for part in str(path).split("."):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def numeric_leaves(data, prefix: str = "", limit: int = 200) -> list[dict]:
    out: list[dict] = []

    def walk(v, path):
        if len(out) >= limit:
            return
        if isinstance(v, bool):
            return
        if isinstance(v, (int, float)):
            out.append({"path": path, "value": v})
        elif isinstance(v, dict):
            for k, x in v.items():
                walk(x, f"{path}.{k}" if path else str(k))
        elif isinstance(v, list):
            for i, x in enumerate(v[:50]):
                walk(x, f"{path}.{i}" if path else str(i))
    walk(data, prefix)
    return out
