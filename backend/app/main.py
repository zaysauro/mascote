"""MUSE API entrypoint."""
import uuid
from contextlib import asynccontextmanager

import psycopg
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import (
    admin_routes,
    automations_routes,
    bi_routes,
    integrations_routes,
    platform_routes,
    tasks_routes,
)
from app.api.routes import router
from app.core.config import get_settings
from app.core.db import close_pool


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    if s.env not in ("development", "test") and (s.jwt_secret.startswith("dev-only") or len(s.jwt_secret) < 32):
        raise RuntimeError("MUSE_JWT_SECRET must be set (>= 32 chars) outside development")
    yield
    close_pool()


app = FastAPI(title="MUSE API", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000"], allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    request.state.request_id = request.headers.get("x-request-id") or uuid.uuid4().hex
    resp = await call_next(request)
    resp.headers["X-Request-ID"] = request.state.request_id
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Cache-Control"] = "no-store"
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
