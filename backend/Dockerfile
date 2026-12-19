# syntax=docker/dockerfile:1
# Mascote backend image (API + worker share it; `ops` target adds pg_dump/openssl for backups).
#   docker build -t mascote-backend ./backend                 # runtime (api/worker)
#   docker build -t mascote-backend-ops --target ops ./backend
ARG PYTHON_IMAGE=python:3.13-slim-trixie

# ---------- deps: resolve the locked, production-only virtualenv ----------
FROM ${PYTHON_IMAGE} AS deps
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /app
COPY pyproject.toml uv.lock ./
# --frozen: fail instead of silently re-resolving if uv.lock is out of date. No dev group.
RUN uv sync --frozen --no-dev --no-install-project

# ---------- runtime ----------
FROM ${PYTHON_IMAGE} AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONFAULTHANDLER=1 \
    PATH="/app/.venv/bin:$PATH"
RUN groupadd --system --gid 10001 mascote \
 && useradd --system --uid 10001 --gid mascote --home-dir /app --shell /usr/sbin/nologin mascote
WORKDIR /app
COPY --from=deps /app/.venv /app/.venv
# Only what runs in production: application, migrations, operational scripts, demo seeds.
COPY app ./app
COPY migrations ./migrations
COPY scripts ./scripts
COPY seeds ./seeds
COPY pyproject.toml ./
RUN python -m compileall -q app scripts seeds \
 && chmod 0755 scripts/backup.sh scripts/restore.sh \
 && chown -R root:root /app && chmod -R a+rX /app
USER mascote:mascote
EXPOSE 8000
# Liveness only (no DB dependency semantics). docker-compose overrides per service:
# api -> /api/ready, worker -> heartbeat file.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["python", "-c", "import sys,urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--no-server-header"]

# ---------- ops: backup/restore tooling (pg_dump 17 must match the server major) ----------
FROM runtime AS ops
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-17 openssl \
 && rm -rf /var/lib/apt/lists/*
USER mascote:mascote
HEALTHCHECK NONE
CMD ["/app/scripts/backup.sh"]
