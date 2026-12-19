"""Agent tool registry. Every tool declares its autonomy level and the permission it needs;
both are enforced in code (agent/executor.py) — never delegated to the model."""
from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from psycopg import Connection

from app.connectors.base import ConnectorError
from app.connectors.registry import enabled_connectors
from app.core.permissions import Autonomy
from app.services import memory
from app.services import tasks as task_svc
from app.services.context import Principal

from .providers import ToolSpec


@dataclass
class ToolOutput:
    data: object
    source: str
    fetched_at: str
    period: str | None = None

    def to_text(self) -> str:
        return json.dumps({"source": self.source, "fetched_at": self.fetched_at, "period": self.period,
                           "data": self.data}, ensure_ascii=False, default=str)


@dataclass
class Tool:
    spec: ToolSpec
    level: int
    # Returns True if the principal may use the tool at all.
    allowed: Callable[[Principal], bool]
    run: Callable[[Connection, Principal, dict, dict], ToolOutput]


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _dept_name(conn: Connection, dept_id) -> str | None:
    if not dept_id:
        return None
    r = conn.execute("SELECT name FROM departments WHERE id=%s", (dept_id,)).fetchone()
    return r["name"] if r else None


# ---------- handlers ----------
def _metrics(conn, p: Principal, agent: dict, inp: dict) -> ToolOutput:
    requested = inp.get("department")
    if not p.can("metrics.read_all"):
        own = _dept_name(conn, p.department_id)
        if requested and own and requested.lower() != own.lower():
            raise PermissionError("indicadores de outro departamento não autorizados")
        requested = own
        if not requested:
            raise PermissionError("usuário sem departamento para escopo de indicadores")
    results, sources, period, fetched = {}, [], None, _now()
    for c in enabled_connectors(conn):
        if "metrics" not in c.capabilities:
            continue
        try:
            r = c.call("metrics", {"department": requested})
        except ConnectorError as e:
            sources.append(f"{c.name}: erro ({e})")
            continue
        results.update(r.data)
        sources.append(r.source)
        period, fetched = r.period or period, r.fetched_at
    if not sources:
        return ToolOutput({"available": False, "reason": "nenhuma integração de indicadores habilitada"},
                          "nenhuma fonte", _now())
    return ToolOutput(results, "; ".join(sources), fetched, period)


def _list_tasks(conn, p: Principal, agent: dict, inp: dict) -> ToolOutput:
    status = inp.get("status")
    sql = ("SELECT t.id, t.title, t.status, t.autonomy_level, t.due_at, t.created_at, d.name AS department "
           "FROM tasks t LEFT JOIN departments d ON d.id = t.department_id WHERE true")
    args: list = []
    if not p.can("tasks.read_all"):
        sql += " AND (t.requested_by = %s OR t.assignee_user_id = %s OR t.department_id = %s)"
        args += [p.user_id, p.user_id, p.department_id]
    if status:
        sql += " AND t.status = %s"
        args.append(status)
    else:
        sql += " AND t.status NOT IN ('completed','cancelled')"
    rows = conn.execute(sql + " ORDER BY t.created_at DESC LIMIT 50", args).fetchall()
    return ToolOutput(rows, "MUSE Task Engine", _now())


def _search_memory(conn, p: Principal, agent: dict, inp: dict) -> ToolOutput:
    rows = memory.search(conn, p, str(inp.get("query", ""))[:300], limit=5)
    return ToolOutput(json.loads(memory.as_tool_text(rows)), "MUSE Organization Memory", _now())


def _create_task(conn, p: Principal, agent: dict, inp: dict) -> ToolOutput:
    t = task_svc.create_task(conn, p.tenant_id, title=str(inp["title"]), description=str(inp.get("description", "")),
                             level=Autonomy.INTERNAL, requested_by=p.user_id, agent_id=agent["id"],
                             department_id=p.department_id, actor=f"agent:{agent['name']}")
    return ToolOutput({"task_id": str(t["id"]), "status": t["status"]}, "MUSE Task Engine", _now())


def _send_notification(conn, p: Principal, agent: dict, inp: dict) -> ToolOutput:
    """Only reached after approval (level 3). Queues the notification in the outbox."""
    channel = inp.get("channel", "dashboard")
    recipient = inp.get("recipient_user_id") or p.user_id
    try:
        recipient = UUID(str(recipient))
    except ValueError:
        raise ValueError("destinatário inválido") from None
    # RLS-scoped lookup: only users of this tenant exist from here.
    if not conn.execute("SELECT 1 FROM users WHERE id=%s AND is_active", (recipient,)).fetchone():
        raise ValueError("destinatário inválido")
    row = conn.execute(
        """INSERT INTO notifications (tenant_id, recipient_user_id, channel, priority, title, body, status)
           VALUES (%s,%s,%s,%s,%s,%s,'queued') RETURNING id, status""",
        (p.tenant_id, recipient, channel, inp.get("priority", "normal"),
         str(inp.get("title") or "Mensagem do assistente")[:200], str(inp["message"])[:4000])).fetchone()
    return ToolOutput({"notification_id": str(row["id"]), "status": row["status"]}, "MUSE Notification Engine",
                      _now())


REGISTRY: dict[str, Tool] = {
    "get_business_metrics": Tool(
        ToolSpec("get_business_metrics",
                 "Consulta indicadores de negócio nas integrações autorizadas. Retorna dados, fonte, período "
                 "e horário da consulta. Opcionalmente filtra por departamento.",
                 {"type": "object", "properties": {"department": {"type": "string"}}, "additionalProperties": False}),
        Autonomy.READ, lambda p: p.can("metrics.read_all") or p.can("metrics.read_department"), _metrics),
    "list_tasks": Tool(
        ToolSpec("list_tasks", "Lista tarefas e pendências visíveis ao usuário. Sem status = abertas.",
                 {"type": "object", "properties": {"status": {"type": "string", "enum": [
                     "pending", "planning", "running", "waiting_approval", "completed", "failed", "cancelled"]}},
                  "additionalProperties": False}),
        Autonomy.READ, lambda p: p.can("tasks.read"), _list_tasks),
    "search_memory": Tool(
        ToolSpec("search_memory", "Busca políticas, processos e documentos na memória organizacional.",
                 {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"],
                  "additionalProperties": False}),
        Autonomy.READ, lambda p: p.can("memory.read"), _search_memory),
    "create_task": Tool(
        ToolSpec("create_task", "Cria uma tarefa interna no MUSE (operação interna, nível 2).",
                 {"type": "object", "properties": {"title": {"type": "string"}, "description": {"type": "string"}},
                  "required": ["title"], "additionalProperties": False}),
        Autonomy.INTERNAL, lambda p: p.can("tasks.create"), _create_task),
    "send_notification": Tool(
        ToolSpec("send_notification",
                 "Envia uma notificação a um usuário (nível 3: sempre exige aprovação humana antes do envio).",
                 {"type": "object", "properties": {
                     "message": {"type": "string"}, "title": {"type": "string"},
                     "channel": {"type": "string", "enum": ["dashboard", "whatsapp", "email"]},
                     "recipient_user_id": {"type": "string"},
                     "priority": {"type": "string", "enum": ["low", "normal", "high", "critical"]}},
                  "required": ["message"], "additionalProperties": False}),
        Autonomy.IMPACT, lambda p: p.can("assistant.use"), _send_notification),
}
