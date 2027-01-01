"""Scheduler entrypoint for the serverless worker (disabled unless MASCOTE_CRON_SECRET / CRON_SECRET is set)."""
import hmac

from fastapi import APIRouter, HTTPException, Request

from app.core.config import get_settings
from app.worker.cycle import run_cycle

router = APIRouter(prefix="/api/internal", include_in_schema=False)


@router.get("/worker")
def worker_cycle(request: Request):
    secret = get_settings().cron_secret
    if not secret:
        raise HTTPException(404, "não encontrado")
    sent = request.headers.get("authorization", "")
    if not hmac.compare_digest(sent.encode(), f"Bearer {secret}".encode()):
        raise HTTPException(401, "não autorizado")
    return run_cycle()
