"""Task Engine API (async: the worker executes; the API only creates, approves, cancels, retries)."""
import json
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.audit import audit
from app.core.db import tenant_tx
from app.core.permissions import approval_permission
from app.services import tasks as task_svc
from app.services.context import Principal

from .deps import current_principal, require

router = APIRouter(prefix="/api/tasks")
COLS = ("id, kind, title, objective, status, autonomy_level, requested_by, assigned_agent_id, department_id, "
        "action, attempts, max_attempts, run_after, current_step, created_at, updated_at, result, error")


def _visible(p: Principal, task: dict) -> bool:
    return p.can("tasks.read_all") or p.user_id in (task["requested_by"], task["assignee_user_id"]) \
        or (task["department_id"] is not None and task["department_id"] == p.department_id)


def _get_visible(conn, p: Principal, tid, lock: bool = False) -> dict:
    task = conn.execute("SELECT * FROM tasks WHERE id=%s" + (" FOR UPDATE" if lock else ""), (tid,)).fetchone()
    if not task or not _visible(p, task):
        raise LookupError
    return task


class TaskIn(BaseModel):
    title: str = Field(min_length=3, max_length=300)
    objective: str = Field(min_length=3, max_length=8000)
    agent_id: UUID | None = None


@router.get("")
def list_tasks(status: str | None = None, p: Principal = Depends(require("tasks.read"))):
    sql, args = f"SELECT {COLS} FROM tasks WHERE true", []
    if not p.can("tasks.read_all"):
        sql += " AND (requested_by=%s OR assignee_user_id=%s OR department_id=%s)"
        args += [p.user_id, p.user_id, p.department_id]
    if status:
        sql += " AND status=%s"
        args.append(status)
    with tenant_tx(p.tenant_id) as conn:
        return conn.execute(sql + " ORDER BY created_at DESC LIMIT 200", args).fetchall()


@router.post("", status_code=201)
def create_task(body: TaskIn, p: Principal = Depends(require("tasks.create"))):
    from app.ai.executor import _resolve_agent

    with tenant_tx(p.tenant_id) as conn:
        try:
            agent = _resolve_agent(conn, p, str(body.agent_id) if body.agent_id else None)
        except PermissionError as e:
            agent, err = None, str(e)
        if agent is None:
            audit(conn, p.tenant_id, "task.create", outcome="denied", user_id=p.user_id, details={"error": err})
    if agent is None:
        raise HTTPException(403, err)
    with tenant_tx(p.tenant_id) as conn:
        t = task_svc.create_task(conn, p.tenant_id, title=body.title, description=body.objective, level=2,
                                 requested_by=p.user_id, agent_id=agent["id"], department_id=p.department_id,
                                 actor=f"user:{p.user_id}")
        conn.execute("UPDATE tasks SET kind='objective', objective=%s WHERE id=%s", (body.objective, t["id"]))
        audit(conn, p.tenant_id, "task.create", user_id=p.user_id, resource=f"task:{t['id']}",
              details={"title": body.title, "agent": agent["name"]})
        return conn.execute(f"SELECT {COLS} FROM tasks WHERE id=%s", (t["id"],)).fetchone()


@router.get("/{tid}")
def task_detail(tid: UUID, p: Principal = Depends(require("tasks.read"))):
    with tenant_tx(p.tenant_id) as conn:
        try:
            _get_visible(conn, p, tid)
        except LookupError:
            raise HTTPException(404, "tarefa não encontrada") from None
        task = conn.execute(f"SELECT {COLS} FROM tasks WHERE id=%s", (tid,)).fetchone()
        steps = conn.execute("SELECT no, tool, input, status, summary, source, at FROM task_steps "
                             "WHERE task_id=%s ORDER BY no, id", (tid,)).fetchall()
        events = conn.execute("SELECT at, from_status, to_status, actor, note FROM task_events "
                              "WHERE task_id=%s ORDER BY at, id", (tid,)).fetchall()
    return {**task, "steps": steps, "events": events}


@router.post("/{tid}/approve")
def approve_task(tid: UUID, p: Principal = Depends(current_principal)):
    deny = None
    with tenant_tx(p.tenant_id) as conn:
        try:
            task = _get_visible(conn, p, tid, lock=True)
        except LookupError:
            task = None
        if task is not None:
            if task["status"] != "waiting_approval":
                deny = (409, f"tarefa em status {task['status']}")
            else:
                needed = approval_permission(task["autonomy_level"]) or "tasks.approve"
                if not p.can(needed):
                    deny = (403, f"permissão necessária: {needed}")
                elif task["requested_by"] == p.user_id and task["autonomy_level"] >= 4:
                    deny = (403, "operações críticas exigem aprovação de outra pessoa")
            if deny:
                audit(conn, p.tenant_id, "task.approve", outcome="denied", user_id=p.user_id,
                      resource=f"task:{tid}", details={"reason": deny[1]})
            else:
                if task["kind"] == "objective":
                    state = task["state"] or {}
                    if not state.get("pending_calls"):
                        deny = (409, "nenhuma etapa aguardando aprovação")
                    else:
                        state["pending_calls"][0]["approved_by"] = str(p.user_id)
                        conn.execute("UPDATE tasks SET state=%s WHERE id=%s", (json.dumps(state), tid))
                if not deny:
                    task_svc.transition(conn, tid, "pending", actor=f"user:{p.user_id}", note="approved",
                                        approved_by=p.user_id)
                    # A resumed segment is a fresh execution: approvals must not consume retry attempts.
                    conn.execute("UPDATE tasks SET run_after=NULL, attempts=0 WHERE id=%s", (tid,))
                    audit(conn, p.tenant_id, "task.approve", user_id=p.user_id, resource=f"task:{tid}",
                          details={"action": task["action"], "level": task["autonomy_level"]})
    if task is None:
        raise HTTPException(404, "tarefa não encontrada")
    if deny:
        raise HTTPException(*deny)
    return {"id": tid, "status": "pending"}


@router.post("/{tid}/cancel")
def cancel_task(tid: UUID, p: Principal = Depends(require("tasks.read"))):
    with tenant_tx(p.tenant_id) as conn:
        try:
            task = _get_visible(conn, p, tid, lock=True)
        except LookupError:
            raise HTTPException(404, "tarefa não encontrada") from None
        if task["requested_by"] != p.user_id and not p.can("tasks.approve"):
            raise HTTPException(403, "sem permissão para cancelar")
        try:
            row = task_svc.transition(conn, tid, "cancelled", actor=f"user:{p.user_id}")
        except task_svc.InvalidTransition as e:
            raise HTTPException(409, str(e)) from None
        audit(conn, p.tenant_id, "task.cancel", user_id=p.user_id, resource=f"task:{tid}")
    return {"id": row["id"], "status": row["status"]}


@router.post("/{tid}/retry")
def retry_task(tid: UUID, p: Principal = Depends(require("tasks.read"))):
    with tenant_tx(p.tenant_id) as conn:
        try:
            task = _get_visible(conn, p, tid, lock=True)
        except LookupError:
            raise HTTPException(404, "tarefa não encontrada") from None
        if task["requested_by"] != p.user_id and not p.can("tasks.approve"):
            raise HTTPException(403, "sem permissão para reexecutar")
        if task["status"] != "failed":
            raise HTTPException(409, f"tarefa em status {task['status']}")
        # A retry never reuses an earlier approval: impact actions go back to waiting_approval and
        # approvals recorded on pending objective steps are cleared.
        conn.execute("UPDATE tasks SET attempts=0, run_after=NULL, error=NULL, approved_by=NULL, approved_at=NULL "
                     "WHERE id=%s", (tid,))
        state = task["state"] or {}
        for call in state.get("pending_calls", []):
            call["approved_by"] = None
        if state:
            conn.execute("UPDATE tasks SET state=%s WHERE id=%s", (json.dumps(state, default=str), tid))
        target = "waiting_approval" if task["kind"] == "action" and task["autonomy_level"] >= 3 else "pending"
        task_svc.transition(conn, tid, target, actor=f"user:{p.user_id}", note="manual retry")
        audit(conn, p.tenant_id, "task.retry", user_id=p.user_id, resource=f"task:{tid}")
    return {"id": tid, "status": target}
