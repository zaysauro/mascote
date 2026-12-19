"""Multi-tenant isolation enforced by Postgres RLS (not only by application code)."""
import psycopg
import pytest

APP = "postgresql://mascote_app:mascote_app_dev@localhost:5432/mascote_test"


def tenant_ids():
    with psycopg.connect("postgresql:///mascote_test") as c:
        return dict(c.execute("SELECT slug, id FROM tenants").fetchall())


def test_no_tenant_context_sees_nothing():
    with psycopg.connect(APP) as c:
        for t in ("users", "documents", "agents", "audit_log", "tenants", "integrations"):
            assert c.execute(f"SELECT count(*) FROM {t}").fetchone()[0] == 0, t


def test_tenant_context_only_sees_own_rows():
    ids = tenant_ids()
    with psycopg.connect(APP) as c:
        c.execute("SELECT set_config('app.tenant_id', %s, false)", (str(ids["aurora"]),))
        emails = [r[0] for r in c.execute("SELECT email FROM users")]
        assert emails and all(e.endswith("@aurora.test") for e in emails)
        assert c.execute("SELECT count(*) FROM documents WHERE content ILIKE '%%rota-prioritaria%%'").fetchone()[0] == 0


def test_cannot_write_into_other_tenant():
    ids = tenant_ids()
    with psycopg.connect(APP) as c:
        c.execute("SELECT set_config('app.tenant_id', %s, false)", (str(ids["aurora"]),))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("INSERT INTO departments (tenant_id, name) VALUES (%s, 'Intrusão')", (ids["vertice"],))


def test_audit_log_is_append_only():
    ids = tenant_ids()
    with psycopg.connect(APP) as c:
        c.execute("SELECT set_config('app.tenant_id', %s, false)", (str(ids["aurora"]),))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("DELETE FROM audit_log")
    with psycopg.connect(APP) as c, pytest.raises(psycopg.errors.InsufficientPrivilege):
        c.execute("UPDATE audit_log SET outcome='success'")


def test_api_token_cannot_reach_other_tenant(client, aurora_owner, vertice_owner):
    a = client.get("/api/memory/search", params={"q": "rota-prioritaria-norte"}, headers=aurora_owner).json()
    v = client.get("/api/memory/search", params={"q": "rota-prioritaria-norte"}, headers=vertice_owner).json()
    assert a == [] and len(v) == 1
    a_users = {u["email"] for u in client.get("/api/users", headers=aurora_owner).json()}
    assert not any(e.endswith("@vertice.test") for e in a_users)
    convs = client.get("/api/assistant/conversations", headers=vertice_owner).json()
    for c in convs:
        r = client.get(f"/api/assistant/conversations/{c['id']}/messages", headers=aurora_owner)
        assert r.status_code == 404
