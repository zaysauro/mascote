"""Phase 3: async Task Engine (objective tasks, approvals mid-plan, crash resume, idempotency),
integration management and connector tools."""
import uuid

import psycopg

from app.ai.providers import LLMResult
from app.worker import engine
from tests.conftest import login

ADMIN = "postgresql:///mascote_test"


class Scripted:
    """Deterministic provider: emits the scripted tool calls in order, then a final summary."""
    name, model = "scripted", "scripted-1"

    def __init__(self, calls: list[tuple[str, dict]]):
        self.calls = list(calls)

    def generate(self, system, messages, tools):
        names = {t.name for t in tools}
        if self.calls:
            tool, inp = self.calls.pop(0)
            assert tool in names, f"{tool} not offered; offered={sorted(names)}"
            return LLMResult([{"type": "tool_use", "id": f"t_{uuid.uuid4().hex[:8]}", "name": tool, "input": inp}],
                             "tool_use", self.name, self.model)
        return LLMResult([{"type": "text", "text": "Resumo: objetivo concluído."}], "end_turn", self.name, self.model)


def _new_task(client, h, objective="Levantar pendências e notificar a diretoria"):
    engine.run_once(provider=Scripted([]))  # drain tasks left by earlier tests so scripts stay per-task
    r = client.post("/api/tasks", headers=h, json={"title": "Rotina de teste", "objective": objective})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_objective_task_pauses_for_approval_and_resumes(client, aurora_owner):
    tid = _new_task(client, aurora_owner)
    provider = Scripted([("list_tasks", {}), ("create_task", {"title": "Revisar leads"}),
                         ("send_notification", {"message": "Resumo semanal pronto"})])
    engine.run_once(provider=provider)
    t = client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()
    assert t["status"] == "waiting_approval" and t["autonomy_level"] == 3
    assert [s["status"] for s in t["steps"]] == ["success", "success", "waiting_approval"]
    assert client.post(f"/api/tasks/{tid}/approve", headers=aurora_owner).json()["status"] == "pending"
    engine.run_once(provider=provider)
    t = client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()
    assert t["status"] == "completed", t
    assert t["result"]["summary"].startswith("Resumo")
    assert [s["status"] for s in t["steps"]][-2:] == ["approved", "success"]
    assert {e["to_status"] for e in t["events"]} >= {"planning", "running", "waiting_approval", "pending", "completed"}


def test_crash_resume_is_idempotent(client, aurora_owner):
    tid = _new_task(client, aurora_owner, "Criar tarefa de follow-up")
    # Simulate a worker that claimed the task, executed create_task, and died before saving progress.
    provider = Scripted([("create_task", {"title": "Follow-up idempotente"})])
    batch = engine.claim("dead-worker")
    assert any(str(t) == tid for _, t in batch)
    with psycopg.connect(ADMIN) as c:
        c.execute("UPDATE tasks SET locked_at = now() - interval '1 hour' WHERE id=%s", (tid,))
        # release the other claimed tasks (if any) so they are not affected
        c.execute("UPDATE tasks SET locked_by=NULL, locked_at=NULL WHERE locked_by='dead-worker' AND id<>%s", (tid,))
    assert engine.reap() >= 1
    with psycopg.connect(ADMIN) as c:
        c.execute("UPDATE tasks SET run_after=NULL WHERE id=%s", (tid,))
    engine.run_once(provider=provider)
    t = client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()
    assert t["status"] == "completed"
    assert any(e["actor"] == "system:reaper" for e in t["events"])
    # replaying the same step key does not create a duplicate
    with psycopg.connect(ADMIN) as c:
        n = c.execute("SELECT count(*) FROM tasks WHERE title='Follow-up idempotente'").fetchone()[0]
    assert n == 1


def test_worker_refuses_unapproved_action():
    with psycopg.connect(ADMIN) as c:
        tid, uid, aid = c.execute(
            "SELECT t.id, u.id, a.id FROM tenants t JOIN users u ON u.tenant_id=t.id AND u.email='owner@aurora.test' "
            "JOIN agents a ON a.tenant_id=t.id AND a.kind='executive' WHERE t.slug='aurora'").fetchone()
        task = c.execute("INSERT INTO tasks (tenant_id, title, status, autonomy_level, requested_by, assigned_agent_id, "
                         "action) VALUES (%s,'forjada','pending',3,%s,%s,'{\"tool\":\"send_notification\","
                         "\"input\":{\"message\":\"x\"}}') RETURNING id", (tid, uid, aid)).fetchone()[0]
    engine.run_once()
    with psycopg.connect(ADMIN) as c:
        status, err = c.execute("SELECT status, error FROM tasks WHERE id=%s", (task,)).fetchone()
    assert status == "failed" and "aprovação" in err


def test_failed_task_retries_with_backoff_then_manual_retry(client, aurora_owner):
    tid = _new_task(client, aurora_owner, "Tarefa que falha")

    class Boom:
        name, model = "boom", "boom"

        def generate(self, *a):
            raise RuntimeError("provedor fora do ar")

    engine.run_once(provider=Boom())
    t = client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()
    assert t["status"] == "pending" and t["attempts"] == 1  # backoff scheduled
    with psycopg.connect(ADMIN) as c:
        c.execute("UPDATE tasks SET run_after=NULL, attempts=max_attempts WHERE id=%s", (tid,))
        c.execute("UPDATE tasks SET attempts = max_attempts - 1 WHERE id=%s", (tid,))
    engine.run_once(provider=Boom())
    assert client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()["status"] == "failed"
    assert client.post(f"/api/tasks/{tid}/retry", headers=aurora_owner).json()["status"] == "pending"
    engine.run_once(provider=Scripted([]))
    assert client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()["status"] == "completed"


def test_task_detail_hidden_from_other_department(client, aurora_owner):
    tid = _new_task(client, aurora_owner)
    colab = login(client, "aurora", "colab@aurora.test")
    assert client.get(f"/api/tasks/{tid}", headers=colab).status_code == 404
    assert client.post("/api/tasks", headers=colab, json={"title": "abc", "objective": "abc"}).status_code == 403


def test_integration_crud_credentials_write_only(client, aurora_owner, private_connectors):
    types = {t["kind"] for t in client.get("/api/integrations/types", headers=aurora_owner).json()}
    assert {"rest_api", "postgres_sql", "mcp", "google_workspace", "monday"} <= types
    bad = client.post("/api/integrations", headers=aurora_owner, json={"kind": "postgres_sql", "name": "CRM ruim",
                      "config": {"queries": {"x": {"sql": "DELETE FROM users"}}}})
    assert bad.status_code == 422
    r = client.post("/api/integrations", headers=aurora_owner, json={
        "kind": "postgres_sql", "name": "CRM fictício",
        "config": {"queries": {"tabelas_por_schema": {
            "sql": "SELECT count(*) AS n FROM pg_tables WHERE schemaname = %(schema)s",
            "description": "Conta tabelas de um schema", "params": {"schema": {"type": "string", "required": True}}}}}})
    assert r.status_code == 201, r.text
    iid = r.json()["id"]
    assert r.json()["has_secret"] is False
    s = client.put(f"/api/integrations/{iid}/credentials", headers=aurora_owner, json={"secret": ADMIN}).json()
    assert s["has_secret"] is True
    detail = client.get(f"/api/integrations/{iid}", headers=aurora_owner).json()
    assert "secret" not in str({k: v for k, v in detail.items() if k != "has_secret" and k != "secret_set_at"})
    assert ADMIN not in str(detail)
    assert detail["capabilities"][0]["name"] == "tabelas_por_schema"
    assert client.post(f"/api/integrations/{iid}/health", headers=aurora_owner).json()["status"] == "healthy"
    with psycopg.connect(ADMIN) as c:
        audit = c.execute("SELECT details::text FROM audit_log WHERE action='integration.credentials_set'").fetchall()
    assert audit and all(ADMIN not in a[0] for a in audit)


def test_agent_queries_integration_through_connector_tool(client, aurora_owner, private_connectors):
    from app.ai import executor
    from app.core.db import tenant_tx
    from app.services.context import load_principal
    with psycopg.connect(ADMIN) as c:
        tid, uid = c.execute("SELECT t.id, u.id FROM tenants t JOIN users u ON u.tenant_id=t.id "
                             "WHERE t.slug='aurora' AND u.email='owner@aurora.test'").fetchone()
    with tenant_tx(tid) as conn:
        p = load_principal(conn, tid, uid)
    r = executor.run_turn(p, "Quantas tabelas há no schema public?",
                          provider=Scripted([("int_crm_fict_cio__tabelas_por_schema", {"schema": "public"})]))
    call = r.tool_calls[0]
    assert call["ok"] and "postgres" in call["source"].lower(), call


def test_connector_tools_respect_department_allow_list(client, aurora_owner):
    iid = next(i["id"] for i in client.get("/api/integrations", headers=aurora_owner).json()
               if i["name"] == "CRM fictício")
    cfg = client.get(f"/api/integrations/{iid}", headers=aurora_owner).json()["config"]
    client.patch(f"/api/integrations/{iid}", headers=aurora_owner,
                 json={"config": {**cfg, "allowed_departments": ["Financeiro"]}})
    from app.ai.tools import connector_tools
    from app.core.db import tenant_tx
    from app.services.context import load_principal
    with psycopg.connect(ADMIN) as c:
        tid = c.execute("SELECT id FROM tenants WHERE slug='aurora'").fetchone()[0]
        users = dict(c.execute("SELECT email, id FROM users WHERE tenant_id=%s", (tid,)).fetchall())
    with tenant_tx(tid) as conn:
        com = load_principal(conn, tid, users["comercial@aurora.test"])
        fin = load_principal(conn, tid, users["financeiro@aurora.test"])
        assert not any("crm" in n for n in connector_tools(conn, com))
        assert any("crm" in n for n in connector_tools(conn, fin))


def test_mcp_tools_disabled_until_admin_enables(client, aurora_owner):
    r = client.post("/api/integrations", headers=aurora_owner, json={"kind": "mcp", "name": "MCP teste",
                    "config": {"url": "https://mcp.example.com/mcp"}}).json()
    with psycopg.connect(ADMIN) as c:
        c.execute("""UPDATE integrations SET config = jsonb_set(config, '{tools}',
                     '[{"name":"apagar_tudo","description":"x","input_schema":{"type":"object"},
                        "level":3,"enabled":false}]') WHERE id=%s""", (r["id"],))
    caps = client.get(f"/api/integrations/{r['id']}", headers=aurora_owner).json()["capabilities"]
    assert caps == [{"name": "apagar_tudo", "level": 3, "description": "x", "enabled": False}]
    com = login(client, "aurora", "comercial@aurora.test")
    assert client.patch(f"/api/integrations/{r['id']}/tools/apagar_tudo", headers=com,
                        json={"enabled": True}).status_code == 403
    ok = client.patch(f"/api/integrations/{r['id']}/tools/apagar_tudo", headers=aurora_owner,
                      json={"enabled": True, "level": 4}).json()
    assert ok["enabled"] and ok["level"] == 4
    # a config edit cannot smuggle a different tool catalog in
    client.patch(f"/api/integrations/{r['id']}", headers=aurora_owner,
                 json={"config": {"url": "https://mcp.example.com/mcp", "tools": []}})
    caps = client.get(f"/api/integrations/{r['id']}", headers=aurora_owner).json()["capabilities"]
    assert caps[0]["level"] == 4


def test_overview_reports_worker(client, aurora_owner):
    engine.heartbeat("test-worker")
    w = client.get("/api/overview", headers=aurora_owner).json()["worker"]
    assert w["online"] is True and "queue_pending" in w


# ---------------- security review #2 regressions ----------------
def test_pg_dsn_ssrf_guard():
    import pytest as _pt

    from app.connectors.base import ConnectorError
    from app.connectors.postgres_sql import _check_dsn
    for dsn in ("postgresql:///mascote", "host=/var/run/postgresql dbname=x", "postgresql://u@127.0.0.1/db",
                "host=db.example.com hostaddr=10.0.0.1 dbname=x", "service=prod", "postgresql://u@10.1.2.3/db",
                "postgresql://u@100.100.100.200/db"):
        with _pt.raises(ConnectorError):
            _check_dsn(dsn)


def test_rest_path_dot_segments_rejected():
    import pytest as _pt

    from app.connectors.base import ConnectorError
    from app.connectors.rest_api import RestApiConnector
    c = RestApiConnector("x", {"base_url": "https://api.example.com/v1/tenants/42/",
                               "endpoints": {"item": {"method": "GET", "path": "items/{id}",
                                                      "params": {"id": {"type": "string", "required": True}}}}}, "t")
    with _pt.raises(ConnectorError):
        c.call("item", {"id": ".."})


def test_interrupted_external_call_is_not_replayed(client, aurora_owner):
    """Worker dies after an approved non-idempotent call started: resume must not run it again."""
    import json as _json

    from app.ai import tools as tools_mod
    runs = []

    def fake_connector_tools(conn, p):
        return {"int_erp__enviar": tools_mod.Tool(
            tools_mod.ToolSpec("int_erp__enviar", "envia", {"type": "object", "properties": {}}), 3,
            lambda _p: True, lambda *a: runs.append(1) or tools_mod.ToolOutput({}, "erp", "now"),
            key="erp:enviar", idempotent=False)}
    orig = tools_mod.connector_tools
    tools_mod.connector_tools = fake_connector_tools
    try:
        tid = _new_task(client, aurora_owner, "Enviar pedido ao ERP")
        engine.run_once(provider=Scripted([("int_erp__enviar", {})]))
        assert client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()["status"] == "waiting_approval"
        client.post(f"/api/tasks/{tid}/approve", headers=aurora_owner)
        # simulate: the call was marked in flight, executed, and the worker crashed before recording it
        with psycopg.connect(ADMIN) as c:
            st = c.execute("SELECT state FROM tasks WHERE id=%s", (tid,)).fetchone()[0]
            st["pending_calls"][0]["in_flight"] = True
            c.execute("UPDATE tasks SET state=%s WHERE id=%s", (_json.dumps(st), tid))
        engine.run_once(provider=Scripted([]))
        t = client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()
        assert runs == [] and t["status"] == "completed"
        assert any("não repetida" in (s["summary"] or "") for s in t["steps"])
    finally:
        tools_mod.connector_tools = orig


def test_approval_invalidated_when_tool_level_rises(client, aurora_owner):
    from app.ai import tools as tools_mod
    level = {"v": 3}
    runs = []

    def fake_connector_tools(conn, p):
        return {"int_erp__ajustar": tools_mod.Tool(
            tools_mod.ToolSpec("int_erp__ajustar", "ajusta", {"type": "object", "properties": {}}), level["v"],
            lambda _p: True, lambda *a: runs.append(1) or tools_mod.ToolOutput({}, "erp", "now"),
            key="erp:ajustar", idempotent=False)}
    orig = tools_mod.connector_tools
    tools_mod.connector_tools = fake_connector_tools
    try:
        tid = _new_task(client, aurora_owner, "Ajustar ERP")
        engine.run_once(provider=Scripted([("int_erp__ajustar", {})]))
        client.post(f"/api/tasks/{tid}/approve", headers=aurora_owner)
        level["v"] = 4  # admin raised the capability to critical after the approval
        engine.run_once(provider=Scripted([]))
        t = client.get(f"/api/tasks/{tid}", headers=aurora_owner).json()
        assert runs == [] and t["status"] == "waiting_approval" and t["autonomy_level"] == 4
        # level 4: the requester cannot approve their own critical step
        assert client.post(f"/api/tasks/{tid}/approve", headers=aurora_owner).status_code == 403
    finally:
        tools_mod.connector_tools = orig


def test_retry_of_failed_impact_action_requires_new_approval(client, aurora_owner):
    with psycopg.connect(ADMIN) as c:
        ten, uid, aid = c.execute(
            "SELECT t.id, u.id, a.id FROM tenants t JOIN users u ON u.tenant_id=t.id AND u.email='owner@aurora.test' "
            "JOIN agents a ON a.tenant_id=t.id AND a.kind='executive' WHERE t.slug='aurora'").fetchone()
        tid = c.execute("INSERT INTO tasks (tenant_id, kind, title, status, autonomy_level, requested_by, "
                        "assigned_agent_id, approved_by, action, error) VALUES (%s,'action','x','failed',3,%s,%s,%s,"
                        "'{\"tool\":\"send_notification\",\"input\":{\"message\":\"x\"}}','boom') RETURNING id",
                        (ten, uid, aid, uid)).fetchone()[0]
    r = client.post(f"/api/tasks/{tid}/retry", headers=aurora_owner).json()
    assert r["status"] == "waiting_approval"
    with psycopg.connect(ADMIN) as c:
        assert c.execute("SELECT approved_by FROM tasks WHERE id=%s", (tid,)).fetchone()[0] is None


def test_agent_created_todo_is_not_executed_by_worker(client, aurora_owner):
    _new_task(client, aurora_owner, "Registrar follow-up")
    engine.run_once(provider=Scripted([("create_task", {"title": "To-do humano"})]))
    engine.run_once(provider=Scripted([]))
    with psycopg.connect(ADMIN) as c:
        kind, status = c.execute("SELECT kind, status FROM tasks WHERE title='To-do humano'").fetchone()
    assert kind == "manual" and status == "pending"
