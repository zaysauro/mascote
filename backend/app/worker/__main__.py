"""Mascote worker: `uv run python -m app.worker`. Polls the Postgres queue (SKIP LOCKED), requeues
tasks from dead workers, and processes tasks one at a time. Safe to run several replicas."""
import logging
import os
import signal
import socket
import time
import uuid

from app.automation import engine as automation
from app.bi import engine as bi_engine
from app.core.config import get_settings
from app.services import domains

from .engine import claim, heartbeat, process_task, reap

log = logging.getLogger("mascote.worker")
_stop = False


def _graceful(*_):
    global _stop
    _stop = True


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    s = get_settings()
    worker_id = f"{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:6]}"
    signal.signal(signal.SIGTERM, _graceful)
    signal.signal(signal.SIGINT, _graceful)
    log.info("worker %s started", worker_id)
    last_reap = last_domains = 0.0
    hb_file = s.worker_heartbeat_file
    while not _stop:
        try:
            heartbeat(worker_id, socket.gethostname())
            if hb_file:  # container healthcheck: file mtime = last loop iteration
                with open(hb_file, "w") as f:
                    f.write(str(time.time()))
            if time.monotonic() - last_domains > 600:
                last_domains = time.monotonic()
                if (d := domains.recheck_due()) and any(d.values()):
                    log.info("domain recheck %s", d)
            if time.monotonic() - last_reap > 30:
                if n := reap():
                    log.info("requeued %s stale task(s)", n)
                last_reap = time.monotonic()
            stats = {**automation.tick(worker_id), **bi_engine.tick(worker_id)}
            if any(stats.values()):
                log.info("automation tick %s", stats)
            batch = claim(worker_id)
            for tenant_id, task_id in batch:
                if _stop:
                    break  # unprocessed claimed tasks are released by the reaper
                status = process_task(tenant_id, task_id, worker_id)
                log.info("task %s -> %s", task_id, status)
            if not batch and not any(stats.values()):
                time.sleep(s.worker_poll_seconds)
        except Exception:  # noqa: BLE001  never let the loop die
            log.exception("worker loop error")
            time.sleep(5)
    log.info("worker %s stopped", worker_id)


if __name__ == "__main__":
    main()
