"""Runtime configuration (env vars prefixed MASCOTE_). No secrets are hardcoded."""
from functools import lru_cache

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MASCOTE_", env_file=".env", extra="ignore")

    env: str = "development"
    # Runtime role (no BYPASSRLS, not table owner).
    database_url: str = "postgresql://mascote_app:mascote_app_dev@localhost:5432/mascote"
    # Platform console role: EXECUTE on the platform functions only (no table access).
    platform_database_url: str = "postgresql://mascote_platform:mascote_platform_dev@localhost:5432/mascote"
    # Owner/admin role: migrations and tenant provisioning only.
    admin_database_url: str = "postgresql:///mascote"

    jwt_secret: str = "dev-only-change-me-0123456789abcdef0123456789abcdef"
    # Rotation: tokens signed with these are still accepted (comma-separated); new tokens use jwt_secret.
    jwt_previous_secrets: str = ""
    session_hours: int = 12
    cookie_secure: bool = False
    # Fernet key(s) for integration credentials (generate: scripts/gen_key.py). Comma-separated for rotation:
    # the first key encrypts, all keys decrypt (scripts/rotate_credentials.py re-encrypts).
    credentials_key: str = ""

    # AI providers. "mock" is deterministic and offline (dev/tests).
    default_provider: str = "mock"
    anthropic_model: str = "claude-opus-5-5"
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = "llama3.1"

    # Allow connectors to reach http:// and private networks (dev/on-prem only).
    allow_private_connectors: bool = False
    worker_poll_seconds: float = 2.0
    worker_lock_timeout_seconds: int = 300
    task_max_attempts: int = 3

    login_max_failures: int = 5
    login_lock_minutes: int = 15
    rate_limit_per_minute: int = 120
    # "memory" (one API instance) or "postgres" (shared across replicas).
    rate_limit_backend: str = "memory"
    # Bearer token for GET /api/metrics (Prometheus text). Empty = endpoint disabled.
    metrics_token: str = ""
    db_pool_max: int = 10
    worker_heartbeat_file: str = ""
    # Serverless hosts: no always-on worker. Work runs in short cycles after successful writes and when a
    # scheduler calls GET /api/internal/worker with `Authorization: Bearer <cron_secret>`.
    serverless: bool = False
    worker_cycle_seconds: float = 45.0
    cron_secret: str = Field("", validation_alias=AliasChoices("MASCOTE_CRON_SECRET", "CRON_SECRET"))
    # Header carrying the client address, only if the platform overwrites it (see app/core/netinfo.py).
    client_ip_header: str = ""
    # Set to false behind a transaction pooler (PgBouncer / Neon pooled endpoint).
    db_prepared_statements: bool = True
    domain_recheck_hours: int = 24
    domain_max_check_failures: int = 3
    chat_rate_limit_per_minute: int = 20


@lru_cache
def get_settings() -> Settings:
    return Settings()
