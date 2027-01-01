"""Serverless mode: bounded worker cycle, scheduler endpoint, client address header, pooler settings."""
import psycopg
import pytest

from app.core.config import Settings, get_settings
from app.worker import cycle

from .conftest import ADMIN_DB


@pytest.fixture
def cfg(monkeypatch):
    s = get_settings()
    return lambda **kw: [monkeypatch.setattr(s, k, v) for k, v in kw.items()]


def _status(tid):
    with psycopg.connect(ADMIN_DB) as c:
        return c.execute("SELECT status FROM tasks WHERE id=%s", (tid,)).fetchone()[0]


def _objective(client, headers):
    r = client.post("/api/tasks", headers=headers, json={"title": "Ciclo", "objective": "Resuma as tarefas abertas"})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def test_scheduler_endpoint_is_closed_by_default_and_needs_the_secret(client, cfg):
    cfg(cron_secret="")
    assert client.get("/api/internal/worker").status_code == 404
    cfg(cron_secret="s" * 40)
    assert client.get("/api/internal/worker").status_code == 401
    assert client.get("/api/internal/worker", headers={"Authorization": "Bearer errado"}).status_code == 401
    r = client.get("/api/internal/worker", headers={"Authorization": "Bearer " + "s" * 40})
    assert r.status_code == 200 and set(r.json()) == {"requeued", "tasks", "automation"}


def test_cycle_runs_queued_work(client, aurora_owner):
    tid = _objective(client, aurora_owner)
    assert _status(tid) == "pending"
    cycle.run_cycle(30)
    assert _status(tid) != "pending"


def test_cycle_starts_nothing_after_its_deadline(client, aurora_owner):
    tid = _objective(client, aurora_owner)
    assert cycle.run_cycle(0)["tasks"] == 0
    assert _status(tid) == "pending"
    cycle.run_cycle(30)


def test_write_triggers_a_cycle_only_in_serverless_mode(client, aurora_owner, cfg):
    assert _status(_objective(client, aurora_owner)) == "pending"
    cfg(serverless=True)
    assert _status(_objective(client, aurora_owner)) != "pending"


def test_background_failure_never_reaches_the_caller(client, aurora_owner, cfg, monkeypatch):
    cfg(serverless=True)
    monkeypatch.setattr(cycle, "run_cycle", lambda: 1 / 0)
    _objective(client, aurora_owner)


def test_client_ip_header_is_ignored_unless_configured(client, cfg):
    def attempt(ip):
        return client.post("/api/auth/login", headers={"x-real-ip": ip}, json={
            "tenant_slug": "aurora", "email": f"n{ip.replace('.', '')}@aurora.test", "password": "x"}).status_code
    codes = [attempt(f"203.0.113.{i}") for i in range(12)]
    assert codes[-1] == 429  # spoofed header does not give a fresh allowance
    cfg(client_ip_header="x-real-ip")
    assert attempt("203.0.113.200") == 401
    assert attempt("nao-e-ip") == 429  # invalid value falls back to the peer address


def test_cron_secret_accepts_the_platform_variable(monkeypatch):
    monkeypatch.setenv("CRON_SECRET", "da-plataforma")
    assert Settings().cron_secret == "da-plataforma"
