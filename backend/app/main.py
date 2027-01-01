"""Mascote API entrypoint."""
import logging
import time
import uuid
from contextlib import asynccontextmanager

import psycopg
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.background import BackgroundTask

from app.api import (
    admin_routes,
    automations_routes,
    bi_routes,
    internal_routes,
    integrations_routes,
    platform_routes,
    tasks_routes,
)
from app.api.routes import router
from app.core import observability
from app.core.config import get_settings
from app.core.db import close_pool
from app.core.netinfo import client_ip
from app.worker.cycle import run_cycle_quietly


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    logging.getLogger("mascote.access").setLevel(logging.INFO)
    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(message)s")
    if s.env not in ("development", "test"):
        prev = [x.strip() for x in s.jwt_previous_secrets.split(",") if x.strip()]
        for sec in [s.jwt_secret, *prev]:
            if sec.startswith("dev-only") or len(sec) < 32:
                raise RuntimeError("MASCOTE_JWT_SECRET / MASCOTE_JWT_PREVIOUS_SECRETS must be >= 32 chars and "
                                   "not the development default outside development")
    yield
    close_pool()


app = FastAPI(title="Mascote API", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000"], allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    rid = request.headers.get("x-request-id") or ""
    # Accept a caller's request id only if it is short and safe to log.
    request.state.request_id = rid if 8 <= len(rid) <= 64 and rid.replace("-", "").isalnum() else uuid.uuid4().hex
    t0 = time.perf_counter()
    try:
        resp = await call_next(request)
    except Exception:
        observability.log_request(request.state.request_id, request.method, observability.route_label(request),
                                  500, time.perf_counter() - t0, client_ip(request))
        raise
    dt = time.perf_counter() - t0
    route = observability.route_label(request)
    if route != "/api/metrics":
        observability.observe(request.method, route, resp.status_code, dt)
    observability.log_request(request.state.request_id, request.method, route, resp.status_code, dt,
                              client_ip(request))
    resp.headers["X-Request-ID"] = request.state.request_id
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if get_settings().cookie_secure:
        resp.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if (get_settings().serverless and request.method in ("POST", "PUT", "PATCH", "DELETE")
            and resp.status_code < 400 and resp.background is None):
        resp.background = BackgroundTask(run_cycle_quietly)  # no always-on worker: run what this write queued
    return resp


@app.exception_handler(psycopg.errors.ForeignKeyViolation)
async def fk_violation(request: Request, exc: Exception):
    # Tenant-scoped FKs reject ids from other tenants; answer like a missing reference.
    return JSONResponse({"detail": "referência inválida"}, status_code=422)


app.include_router(router)
app.include_router(tasks_routes.router)
app.include_router(integrations_routes.router)
app.include_router(automations_routes.router)
app.include_router(bi_routes.router)
app.include_router(admin_routes.router)
app.include_router(platform_routes.router)
app.include_router(internal_routes.router)
