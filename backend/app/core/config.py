"""Runtime configuration (env vars prefixed MUSE_). No secrets are hardcoded."""
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MUSE_", env_file=".env", extra="ignore")

    env: str = "development"
    # Runtime role (no BYPASSRLS, not table owner).
    database_url: str = "postgresql://muse_app:muse_app_dev@localhost:5432/muse"
    # Owner/admin role: migrations and tenant provisioning only.
    admin_database_url: str = "postgresql:///muse"

    jwt_secret: str = "dev-only-change-me-0123456789abcdef0123456789abcdef"
    session_hours: int = 12
    cookie_secure: bool = False
    # Fernet key for integration credentials (generate: scripts/gen_key.py).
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
    chat_rate_limit_per_minute: int = 20


@lru_cache
def get_settings() -> Settings:
    return Settings()
