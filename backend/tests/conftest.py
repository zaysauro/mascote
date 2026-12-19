"""Test harness: a dedicated database (mascote_test) recreated per session with fictitious tenants.
The API runs as the least-privilege role `mascote_app`, so RLS is exercised for real."""
import os

os.environ["MASCOTE_DATABASE_URL"] = "postgresql://mascote_app:mascote_app_dev@localhost:5432/mascote_test"
os.environ["MASCOTE_ADMIN_DATABASE_URL"] = "postgresql:///mascote_test"
os.environ["MASCOTE_PLATFORM_DATABASE_URL"] = "postgresql://mascote_platform:mascote_platform_dev@localhost:5432/mascote_test"
os.environ["MASCOTE_DEFAULT_PROVIDER"] = "mock"
os.environ["MASCOTE_CREDENTIALS_KEY"] = "N2Vq0cXQ3wq4mYQ3mZqv0sJx1l0m7n2b5c8d9e0f1g4="  # test-only key

import psycopg
import pytest
from fastapi.testclient import TestClient

ADMIN_SERVER = "postgresql:///postgres"
ADMIN_DB = os.environ["MASCOTE_ADMIN_DATABASE_URL"]
PW = "mascote-demo-2026"


@pytest.fixture(scope="session", autouse=True)
def database():
    with psycopg.connect(ADMIN_SERVER, autocommit=True) as c:
        c.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='mascote_test'")
        c.execute("DROP DATABASE IF EXISTS mascote_test")
    import subprocess
    import sys
    subprocess.run([sys.executable, "-m", "scripts.bootstrap_db", "--db", "mascote_test"], check=True,
                   capture_output=True)
    from scripts.seed_demo import main as seed
    seed(ADMIN_DB)
    yield
    from app.core.db import close_pool
    close_pool()


@pytest.fixture(autouse=True)
def _reset_limits():
    from app.core.ratelimit import limiter
    limiter.reset()


@pytest.fixture
def client():
    from app.main import app
    with TestClient(app) as c:
        yield c


def login(client, slug: str, email: str, password: str = PW) -> dict:
    r = client.post("/api/auth/login", json={"tenant_slug": slug, "email": email, "password": password},
                    headers={"X-Mascote-Client": "api"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def aurora_owner(client):
    return login(client, "aurora", "owner@aurora.test")


@pytest.fixture
def vertice_owner(client):
    return login(client, "vertice", "owner@vertice.test")


@pytest.fixture
def private_connectors(monkeypatch):
    """Allows connectors to reach the local test database (blocked by the SSRF guard in production)."""
    from app.core.config import get_settings
    monkeypatch.setattr(get_settings(), "allow_private_connectors", True)
