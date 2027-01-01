"""Bounded worker cycle for hosts without an always-on process (serverless). Same engine, queue and
guarantees as `python -m app.worker`: SKIP LOCKED makes overlapping cycles safe, and a cycle killed halfway
leaves its task to the reaper."""
import logging
import time
import uuid

from app.automation import engine as automation
from app.bi import engine as bi_engine
from app.core.config import get_settings
from app.services import domains

from .engine import claim, heartbeat, process_task, reap

log = logging.getLogger("mascote.worker")


def run_cycle(max_seconds: float | None = None) -> dict:
    """Runs due work until the queue is empty or `max_seconds` have passed (no new work starts after that)."""
    deadline = time.monotonic() + (get_settings().worker_cycle_seconds if max_seconds is None else max_seconds)
    worker_id = f"cycle-{uuid.uuid4().hex[:10]}"
    heartbeat(worker_id, "serverless")
    out = {"requeued": reap(), "tasks": 0, "automation": 0}
    domains.recheck_due()
    while time.monotonic() < deadline:
        stats = {**automation.tick(worker_id), **bi_engine.tick(worker_id)}
        ticked = sum(int(v or 0) for v in stats.values())
        out["automation"] += ticked
        batch = claim(worker_id, 1)  # one at a time: never hold tasks this cycle may not reach
        for tenant_id, task_id in batch:
            log.info("task %s -> %s", task_id, process_task(tenant_id, task_id, worker_id))
            out["tasks"] += 1
        if not batch and not ticked:
            break
    return out


def run_cycle_quietly() -> None:
    """Background use after a response: a failure here must never reach the caller."""
    try:
        run_cycle()
    except Exception:
        log.exception("worker cycle error")
