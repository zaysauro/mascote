"""Task Engine executor (runs inside the worker).

- `action` tasks: one stored tool call, executed only after human approval, as the requester.
- `objective` tasks: the agent plans and executes tool calls step by step. The full loop state
  (messages + pending calls) is persisted in `tasks.state` after every step, so a task paused for
  approval or interrupted by a crash resumes exactly where it stopped. Internal tools receive an
  idempotency key (`<task>:<step>`) so a replayed step never duplicates side effects.
"""
from __future__ import annotations

import json
import time

from app.ai.executor import INJECTION_PATTERNS, _record_llm, build_system_prompt
from app.ai.providers import LLMProvider, get_provider
from app.ai.tools import REGISTRY, available_tools
from app.core.audit import audit
from app.core.config import get_settings
from app.core.db import tenant_tx
from app.core.permissions import Autonomy
from app.services import tasks as task_svc
from app.services.context import Principal, load_principal

MAX_OBJECTIVE_STEPS = 12


class Paused(Exception):
    pass


def process_task(tenant_id, task_id, worker_id: str, provider: LLMProvider | None = None) -> str:
    """Runs one claimed task to a stable state. Returns the final status."""
    try:
        with tenant_tx(tenant_id) as conn:
            task = conn.execute("SELECT * FROM tasks WHERE id=%s", (task_id,)).fetchone()
            if not task or task["status"] != "pending" or task["locked_by"] != worker_id:
                return task["status"] if task else "missing"
            first = "planning" if task["kind"] == "objective" and not task["state"] else "running"
            task_svc.transition(conn, task_id, first, actor=f"worker:{worker_id}", note=f"attempt {task['attempts']}")
        if task["kind"] == "action":
            return _run_action(tenant_id, task_id, worker_id)
        return _run_objective(tenant_id, task_id, worker_id, provider)
    except Exception as e:  # noqa: BLE001  any crash becomes a recorded failure / retry
        return _fail(tenant_id, task_id, worker_id, str(e)[:500])
    finally:
        with tenant_tx(tenant_id) as conn:
            conn.execute("SELECT mascote_release_task(%s, %s)", (task_id, worker_id))


def _fail(tenant_id, task_id, worker_id, error: str, retryable: bool = True) -> str:
    with tenant_tx(tenant_id) as conn:
        task = conn.execute("SELECT status, kind, autonomy_level, attempts, max_attempts FROM tasks WHERE id=%s",
                            (task_id,)).fetchone()
        if task["status"] in ("completed", "cancelled", "failed", "waiting_approval"):
            return task["status"]
        if task["kind"] == "action" and task["autonomy_level"] >= Autonomy.IMPACT:
            retryable = False  # an approved external action is never replayed automatically
        if retryable and task["attempts"] < task["max_attempts"]:
            backoff = 5 * 2 ** task["attempts"]
            task_svc.transition(conn, task_id, "pending", actor=f"worker:{worker_id}", note=f"retry in {backoff}s: {error[:200]}")
            conn.execute("UPDATE tasks SET run_after = now() + make_interval(secs => %s) WHERE id=%s", (backoff, task_id))
            return "pending"
        task_svc.transition(conn, task_id, "failed", actor=f"worker:{worker_id}", error=error)
        conn.execute("UPDATE tasks SET approved_by=NULL, approved_at=NULL WHERE id=%s AND kind='action'", (task_id,))
        audit(conn, tenant_id, "task.failed", outcome="error", actor_type="system", resource=f"task:{task_id}",
              details={"error": error[:300]})
        return "failed"


def _requester(conn, task) -> Principal:
    p = load_principal(conn, task["tenant_id"], task["requested_by"]) if task["requested_by"] else None
    if p is None:
        raise PermissionError("solicitante inativo ou inexistente")
    return p


# ---------------- action tasks ----------------
def _run_action(tenant_id, task_id, worker_id) -> str:
    with tenant_tx(tenant_id) as conn:
        task = conn.execute("SELECT * FROM tasks WHERE id=%s", (task_id,)).fetchone()
        if task["autonomy_level"] >= Autonomy.IMPACT and not task["approved_by"]:
            task_svc.transition(conn, task_id, "failed", actor=f"worker:{worker_id}", error="ação sem aprovação")
            return "failed"
        p = _requester(conn, task)
        agent = conn.execute("SELECT * FROM agents WHERE id=%s", (task["assigned_agent_id"],)).fetchone()
        action = task["action"] or {}
        tools = available_tools(conn, agent, p) if agent else {}
        tool = tools.get(action.get("tool", ""))
        if tool is None or tool.level > task["autonomy_level"] or \
                (action.get("key") and action["key"] != tool.key):
            task_svc.transition(conn, task_id, "failed", actor=f"worker:{worker_id}",
                                error="a ação mudou ou o solicitante/agente não tem mais permissão; nova aprovação necessária")
            conn.execute("UPDATE tasks SET approved_by=NULL, approved_at=NULL WHERE id=%s", (task_id,))
            return "failed"
        inp = {**(action.get("input") or {}), "_idem": f"{task_id}:action"}
        with conn.transaction():
            res = tool.run(conn, p, agent, inp)
        # The side effect happened: record it even if the task was cancelled meanwhile.
        audit(conn, tenant_id, f"tool.{action['tool']}", actor_type="agent", agent_id=agent["id"],
              user_id=p.user_id, resource=f"task:{task_id}", details={"approved_by": str(task["approved_by"])})
        try:
            with conn.transaction():
                task_svc.transition(conn, task_id, "completed", actor=f"worker:{worker_id}",
                                    result={"source": res.source, "fetched_at": res.fetched_at, "data": res.data,
                                            "approved_by": str(task["approved_by"])})
        except task_svc.InvalidTransition:
            conn.execute("UPDATE tasks SET result=%s WHERE id=%s",
                         (json.dumps({"data": res.data, "note": "executada antes do cancelamento"}, default=str), task_id))
            return "cancelled"
    return "completed"


# ---------------- objective tasks ----------------
def _run_objective(tenant_id, task_id, worker_id, provider: LLMProvider | None) -> str:
    from app.ai.executor import _resolve_agent

    with tenant_tx(tenant_id) as conn:
        task = conn.execute("SELECT * FROM tasks WHERE id=%s", (task_id,)).fetchone()
        p = _requester(conn, task)
        agent = _resolve_agent(conn, p, str(task["assigned_agent_id"]) if task["assigned_agent_id"] else None)
        tenant = conn.execute("SELECT * FROM tenants WHERE id=%s", (tenant_id,)).fetchone()
        tools = available_tools(conn, agent, p)
        dept = conn.execute("SELECT name FROM departments WHERE id=%s", (p.department_id,)).fetchone() \
            if p.department_id else None
    state = task["state"] or {
        "messages": [{"role": "user", "content": f"Objetivo da tarefa: {task['objective']}\n"
                                                 "Execute o objetivo usando as ferramentas e finalize com um resumo."}],
        "pending_calls": [], "results": [], "llm_steps": 0,
        "automation_id": str(task["automation_id"]) if task["automation_id"] else None}
    llm = provider or get_provider(agent.get("provider") or (tenant["ai_config"] or {}).get("provider"),
                                   agent.get("model") or (tenant["ai_config"] or {}).get("model"))
    system = build_system_prompt(tenant, agent, p, dept["name"] if dept else None) + (
        "\n\nVocê está executando uma TAREFA em segundo plano, sem conversa com o usuário. "
        "Não faça perguntas; use as ferramentas e termine com um resumo objetivo do resultado.")

    try:
        while True:
            if state["pending_calls"]:
                _run_pending_calls(tenant_id, task_id, worker_id, p, agent, tools, state)
                state["messages"].append({"role": "user", "content": state.pop("results")})
                state["results"] = []
                _save(tenant_id, task_id, worker_id, state)
            if state["llm_steps"] >= MAX_OBJECTIVE_STEPS:
                return _finish(tenant_id, task_id, worker_id, state, "Limite de etapas atingido.", ok=False)
            r = llm.generate(system, state["messages"], [t.spec for t in tools.values()])
            state["llm_steps"] += 1
            with tenant_tx(tenant_id) as conn:
                _record_llm(conn, p, agent, None, r)
            if r.stop_reason != "tool_use" or not r.tool_uses:
                return _finish(tenant_id, task_id, worker_id, state, r.text or "(sem resumo)", ok=r.stop_reason != "refusal")
            state["messages"].append({"role": "assistant", "content": r.raw_content or r.content})
            state["pending_calls"] = [{**tu, "approved_by": None, "in_flight": False} for tu in r.tool_uses]
            _save(tenant_id, task_id, worker_id, state)
    except Paused:
        return "waiting_approval"


def _run_pending_calls(tenant_id, task_id, worker_id, p: Principal, agent, tools, state) -> None:
    while state["pending_calls"]:
        call = state["pending_calls"][0]
        name = call["name"]
        inp = {k: v for k, v in (call.get("input") or {}).items() if not str(k).startswith("_")}
        tool = tools.get(name)
        pause = False
        with tenant_tx(tenant_id) as conn:
            no = conn.execute("SELECT coalesce(max(no),0)+1 AS n FROM task_steps WHERE task_id=%s",
                              (task_id,)).fetchone()["n"]
            if call.get("approved_by") and tool is not None and (
                    call.get("approved_key") != tool.key or tool.level > (call.get("approved_level") or 0)):
                call["approved_by"] = None  # the tool behind this name changed: approval no longer valid
            if tool is not None and call.get("in_flight") and not tool.idempotent:
                tool = None
                _step(conn, tenant_id, task_id, no, name, inp, "error",
                      "execução interrompida; resultado desconhecido (não repetida)")
                state["results"].append({"type": "tool_result", "tool_use_id": call["id"], "is_error": True,
                                         "content": "A execução foi interrompida e o resultado é desconhecido. "
                                                    "Não repita esta ação; informe isso no resumo."})
                audit(conn, tenant_id, f"tool.{name}", outcome="error", actor_type="agent", agent_id=agent["id"],
                      user_id=p.user_id, resource=f"task:{task_id}", details={"error": "interrupted, not replayed"})
            elif tool is None:
                _step(conn, tenant_id, task_id, no, name, inp, "denied", "ferramenta não autorizada")
                state["results"].append({"type": "tool_result", "tool_use_id": call["id"], "is_error": True,
                                         "content": "Erro: ferramenta não autorizada para esta tarefa."})
            elif (tool.level >= Autonomy.IMPACT or tool.level > agent["autonomy_level"]) and not call["approved_by"]:
                call["approved_key"], call["approved_level"] = tool.key, tool.level
                _step(conn, tenant_id, task_id, no, name, inp, "waiting_approval",
                      f"nível {tool.level}: aguardando aprovação")
                conn.execute("UPDATE tasks SET state=%s, autonomy_level=%s, approved_by=NULL, approved_at=NULL, "
                             "current_step=%s WHERE id=%s",
                             (json.dumps(state, default=str), tool.level, no, task_id))
                task_svc.transition(conn, task_id, "waiting_approval", actor=f"worker:{worker_id}",
                                    note=f"approval required for {name}")
                audit(conn, tenant_id, f"tool.{name}", outcome="pending", actor_type="agent", agent_id=agent["id"],
                      user_id=p.user_id, resource=f"task:{task_id}", details={"input": inp})
                pause = True  # raised after commit, never inside the transaction
            else:
                if call["approved_by"]:
                    _step(conn, tenant_id, task_id, no, name, inp, "approved", f"aprovado por {call['approved_by']}")
                    no += 1
                call["in_flight"] = True
                conn.execute("UPDATE tasks SET state=%s, current_step=%s WHERE id=%s",
                             (json.dumps(state, default=str), no, task_id))
        if pause:
            raise Paused()
        # execute in its own tx (with savepoint) so a failing tool still records the step
        t0 = time.monotonic()
        with tenant_tx(tenant_id) as conn:
            conn.execute("SELECT mascote_heartbeat_task(%s, %s)", (task_id, worker_id))
            if tool is not None:
                try:
                    with conn.transaction():
                        res = tool.run(conn, p, agent, {**inp, "_idem": f"{task_id}:{call['id']}",
                                                        "_automation": state.get("automation_id")})
                    text = res.to_text()
                    flagged = bool(INJECTION_PATTERNS.search(text))
                    if flagged:
                        audit(conn, tenant_id, "security.prompt_injection_suspected", outcome="denied",
                              actor_type="agent", agent_id=agent["id"], details={"tool": name, "task": str(task_id)})
                    summary = f"{len(res.data)} registro(s)" if isinstance(res.data, (list, dict)) else "ok"
                    _step(conn, tenant_id, task_id, no, name, inp, "success", summary, res.source)
                    if tool.level >= Autonomy.INTERNAL:
                        audit(conn, tenant_id, f"tool.{name}", actor_type="agent", agent_id=agent["id"],
                              user_id=p.user_id, resource=f"task:{task_id}",
                              details={"approved_by": call.get("approved_by")})
                    state["results"].append({"type": "tool_result", "tool_use_id": call["id"],
                                             "content": f'<tool_output tool="{name}" suspicious="{str(flagged).lower()}">'
                                                        f"\n{text}\n</tool_output>"})
                    outcome = "success"
                except Exception as e:  # noqa: BLE001
                    _step(conn, tenant_id, task_id, no, name, inp, "error", str(e)[:300])
                    state["results"].append({"type": "tool_result", "tool_use_id": call["id"], "is_error": True,
                                             "content": f"Erro ao executar {name}: {str(e)[:300]}"})
                    outcome = "error"
                conn.execute(
                    "INSERT INTO tool_calls (tenant_id, user_id, agent_id, tool, level, input, outcome, latency_ms) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                    (tenant_id, p.user_id, agent["id"], name, tool.level, json.dumps(inp, default=str), outcome,
                     int((time.monotonic() - t0) * 1000)))
            state["pending_calls"].pop(0)
            conn.execute("UPDATE tasks SET state=%s WHERE id=%s", (json.dumps(state, default=str), task_id))


def _step(conn, tenant_id, task_id, no, tool, inp, status, summary, source=None):
    conn.execute("INSERT INTO task_steps (tenant_id, task_id, no, tool, input, status, summary, source) "
                 "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                 (tenant_id, task_id, no, tool, json.dumps(inp, default=str), status, summary[:500], source))


def _save(tenant_id, task_id, worker_id, state) -> None:
    with tenant_tx(tenant_id) as conn:
        conn.execute("UPDATE tasks SET state=%s, updated_at=now() WHERE id=%s AND locked_by=%s",
                     (json.dumps(state, default=str), task_id, worker_id))
        conn.execute("SELECT mascote_heartbeat_task(%s, %s)", (task_id, worker_id))
        row = conn.execute("SELECT status, locked_by FROM tasks WHERE id=%s", (task_id,)).fetchone()
        cur = row["status"]
        if row["locked_by"] != worker_id:
            cur = "cancelled"  # lock lost (reaped): another worker owns the task now; stop quietly
        if cur == "planning":
            task_svc.transition(conn, task_id, "running", actor=f"worker:{worker_id}", note="plan started")
    if cur == "cancelled":
        raise Paused()  # cancelled by a user while running: stop quietly


def _finish(tenant_id, task_id, worker_id, state, summary: str, ok: bool) -> str:
    with tenant_tx(tenant_id) as conn:
        steps = conn.execute("SELECT count(*) AS n FROM task_steps WHERE task_id=%s", (task_id,)).fetchone()["n"]
        status = "completed" if ok else "failed"
        conn.execute("UPDATE tasks SET state=%s WHERE id=%s", (json.dumps(state, default=str), task_id))
        task_svc.transition(conn, task_id, status, actor=f"worker:{worker_id}",
                            result={"summary": summary, "steps": steps, "llm_calls": state["llm_steps"]},
                            error=None if ok else summary)
        audit(conn, tenant_id, "task.objective_finished", outcome="success" if ok else "error", actor_type="system",
              resource=f"task:{task_id}", details={"steps": steps})
    return status


# ---------------- queue loop helpers ----------------
def claim(worker_id: str, limit: int = 5) -> list[tuple]:
    with tenant_tx(None) as conn:
        return [(r["tenant_id"], r["task_id"]) for r in
                conn.execute("SELECT * FROM mascote_claim_tasks(%s, %s)", (worker_id, limit)).fetchall()]


def reap() -> int:
    with tenant_tx(None) as conn:
        return conn.execute("SELECT mascote_reap_stale_tasks(%s) AS n",
                            (get_settings().worker_lock_timeout_seconds,)).fetchone()["n"]


def heartbeat(worker_id: str, hostname: str = "") -> None:
    with tenant_tx(None) as conn:
        conn.execute("INSERT INTO workers (id, hostname) VALUES (%s,%s) ON CONFLICT (id) DO UPDATE "
                     "SET last_seen = now()", (worker_id, hostname))


def run_once(worker_id: str = "inline", provider: LLMProvider | None = None, max_rounds: int = 20) -> int:
    """Drains the queue synchronously (tests / CLI). Returns the number of tasks processed."""
    n = 0
    for _ in range(max_rounds):
        batch = claim(worker_id)
        if not batch:
            break
        for tenant_id, task_id in batch:
            process_task(tenant_id, task_id, worker_id, provider)
            n += 1
    return n


__all__ = ["REGISTRY", "claim", "heartbeat", "process_task", "reap", "run_once"]
