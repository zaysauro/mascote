"""Task Engine state machine. Transitions are validated and every change is recorded."""
import json

from psycopg import Connection

TRANSITIONS: dict[str, set[str]] = {
    "pending": {"planning", "running", "waiting_approval", "cancelled", "failed"},
    "planning": {"running", "waiting_approval", "completed", "failed", "cancelled", "pending"},
    "running": {"completed", "failed", "waiting_approval", "cancelled", "pending"},
    "waiting_approval": {"pending", "cancelled"},
    "completed": set(), "failed": {"pending", "waiting_approval"}, "cancelled": set(),
}


class InvalidTransition(Exception):
    pass


def create_task(conn: Connection, tenant_id, *, title: str, description: str = "", status: str = "pending",
                level: int = 2, requested_by=None, agent_id=None, department_id=None, action=None,
                idempotency_key: str | None = None, actor: str = "system") -> dict:
    if idempotency_key:
        existing = conn.execute("SELECT * FROM tasks WHERE idempotency_key=%s", (idempotency_key,)).fetchone()
        if existing:
            return existing
    row = conn.execute(
        """INSERT INTO tasks (tenant_id, kind, title, description, status, autonomy_level, requested_by,
                              assigned_agent_id, department_id, action, idempotency_key)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
        (tenant_id, "action" if action else "manual", title[:300], description, status, level, requested_by,
         agent_id, department_id, json.dumps(action) if action else None, idempotency_key)).fetchone()
    conn.execute("INSERT INTO task_events (tenant_id, task_id, from_status, to_status, actor, note) "
                 "VALUES (%s,%s,NULL,%s,%s,'created')", (tenant_id, row["id"], status, actor))
    return row


def transition(conn: Connection, task_id, to_status: str, *, actor: str, note: str = "",
               result=None, error: str | None = None, approved_by=None) -> dict:
    task = conn.execute("SELECT * FROM tasks WHERE id=%s FOR UPDATE", (task_id,)).fetchone()
    if not task:
        raise LookupError("task not found")
    if to_status not in TRANSITIONS[task["status"]]:
        raise InvalidTransition(f"{task['status']} -> {to_status}")
    row = conn.execute(
        """UPDATE tasks SET status=%s, updated_at=now(), result=COALESCE(%s, result),
               error=COALESCE(%s, error), approved_by=COALESCE(%s::uuid, approved_by),
               approved_at=CASE WHEN %s::uuid IS NOT NULL THEN now() ELSE approved_at END
           WHERE id=%s RETURNING *""",
        (to_status, json.dumps(result, default=str) if result is not None else None, error,
         approved_by, approved_by, task_id)).fetchone()
    conn.execute("INSERT INTO task_events (tenant_id, task_id, from_status, to_status, actor, note) "
                 "VALUES (%s,%s,%s,%s,%s,%s)", (task["tenant_id"], task_id, task["status"], to_status, actor, note))
    return row
