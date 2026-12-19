"""Phase 3 connectors: Google Workspace, generic REST, read-only PostgreSQL, MCP client.
No network: HTTP goes through httpx.MockTransport and DNS is monkeypatched to a public IP."""
import json
from urllib.parse import parse_qs, urlparse

import httpx
import psycopg
import pytest

from app.connectors.base import ConnectorError
from app.connectors.google_workspace import GoogleWorkspaceConnector
from app.connectors.mcp_client import McpConnector
from app.connectors.postgres_sql import PostgresSqlConnector
from app.connectors.rest_api import RestApiConnector

TEST_DSN = "postgresql:///mascote_test"


@pytest.fixture(autouse=True)
def public_dns(monkeypatch):
    monkeypatch.setattr("app.connectors.net.socket.getaddrinfo",
                        lambda host, port, *a, **k: [(2, 1, 6, "", ("93.184.216.34", port))])


def mock(handler):
    return httpx.MockTransport(handler)


# ---------------- Google Workspace ----------------
GSECRET = json.dumps({"client_id": "cid", "client_secret": "csecret", "refresh_token": "rtok"})


def google_handler(calls):
    def h(req: httpx.Request):
        calls.append(req)
        if req.url.host == "oauth2.googleapis.com":
            form = parse_qs(req.content.decode())
            assert form["grant_type"] == ["refresh_token"] and form["refresh_token"] == ["rtok"]
            return httpx.Response(200, json={"access_token": "at-1", "expires_in": 3600})
        assert req.headers["Authorization"] == "Bearer at-1"
        if "/calendar/v3/" in req.url.path:
            q = req.url.params
            assert q["singleEvents"] == "true" and q["orderBy"] == "startTime" and "timeMin" in q
            return httpx.Response(200, json={"items": [
                {"summary": "Reunião", "start": {"dateTime": "2026-12-19T10:00:00Z"},
                 "end": {"dateTime": "2026-12-19T11:00:00Z"}, "attendees": [{}, {}, {}]}]})
        if "/drive/v3/files" in req.url.path:
            return httpx.Response(200, json={"files": [{"id": "f1", "name": "Proposta"}],
                                             "q": req.url.params["q"]})
        if "/v4/spreadsheets/" in req.url.path:
            return httpx.Response(200, json={"range": "A1:B2", "values": [["a", "b"], ["1", "2"]]})
        return httpx.Response(404)
    return h


def test_google_token_refresh_and_cache():
    calls = []
    g = GoogleWorkspaceConnector("gw", {}, GSECRET, transport=mock(google_handler(calls)))
    r = g.call("calendar_events", {})
    assert r.data == [{"summary": "Reunião", "start": "2026-12-19T10:00:00Z", "end": "2026-12-19T11:00:00Z",
                       "attendees": 3}]
    assert "Google Calendar primary" in r.source
    g.call("sheets_read", {"spreadsheet_id": "s1", "range": "A1:B2"})
    token_calls = [c for c in calls if c.url.host == "oauth2.googleapis.com"]
    assert len(token_calls) == 1  # cached
    assert all(c.method == "GET" for c in calls if c.url.host != "oauth2.googleapis.com")


def test_google_drive_query_escaping():
    calls = []
    g = GoogleWorkspaceConnector("gw", {}, GSECRET, transport=mock(google_handler(calls)))
    g.call("drive_search", {"query": "O'Brien"})
    q = calls[-1].url.params["q"]
    assert q.startswith("name contains 'O\\'Brien'")
    assert "webViewLink" in calls[-1].url.params["fields"]


def test_google_allow_lists():
    g = GoogleWorkspaceConnector("gw", {"allowed_calendars": ["vendas@x"], "allowed_spreadsheets": ["s1"]},
                                 GSECRET, transport=mock(google_handler([])))
    with pytest.raises(ConnectorError):
        g.call("calendar_events", {"calendar_id": "primary"})
    with pytest.raises(ConnectorError):
        g.call("sheets_read", {"spreadsheet_id": "s2", "range": "A1"})
    assert g.call("sheets_read", {"spreadsheet_id": "s1", "range": "A1:B2"}).data[1] == ["1", "2"]


def test_google_health_and_bad_secret():
    assert GoogleWorkspaceConnector("gw", {}, None).health().status == "unconfigured"
    ok = GoogleWorkspaceConnector("gw", {}, GSECRET, transport=mock(google_handler([])))
    assert ok.health().status == "healthy"
    bad = GoogleWorkspaceConnector("gw", {}, GSECRET, transport=mock(lambda r: httpx.Response(400)))
    h = bad.health()
    assert h.status == "down" and "csecret" not in (h.error or "") and "rtok" not in (h.error or "")
    assert GoogleWorkspaceConnector("gw", {}, "not-json").health().status == "down"
    with pytest.raises(ValueError):
        GoogleWorkspaceConnector.validate_config({"allowed_calendars": "primary"})


# ---------------- REST API ----------------
ENDPOINTS = {
    "get_lead": {"method": "GET", "path": "/leads/{id}", "description": "Busca lead", "level": 1,
                 "params": {"id": {"type": "string", "required": True, "in": "path"},
                            "expand": {"type": "boolean", "in": "query"}}},
    "create_lead": {"method": "POST", "path": "/leads", "level": 1,
                    "params": {"name": {"type": "string", "required": True, "in": "body"},
                               "value": {"type": "number", "in": "body"}}},
    "escape": {"method": "GET", "path": "https://evil.example.net/x", "level": 1},
}
REST_CFG = {"base_url": "https://api.example.com/v1", "auth_scheme": "Bearer", "endpoints": ENDPOINTS}


def rest(handler, cfg=REST_CFG):
    return RestApiConnector("crm", cfg, "s3cr3t", transport=mock(handler))


def test_rest_dynamic_capabilities_and_levels():
    caps = rest(lambda r: httpx.Response(200)).list_capabilities()
    assert caps["get_lead"].level == 1
    assert caps["create_lead"].level == 3  # non-GET forced to >= 3
    assert caps["get_lead"].input_schema["required"] == ["id"]
    assert caps["create_lead"].input_schema["properties"]["value"]["type"] == "number"


def test_rest_happy_path_get_and_post():
    seen = []

    def h(req):
        seen.append(req)
        assert req.headers["Authorization"] == "Bearer s3cr3t"
        if req.method == "GET":
            return httpx.Response(200, json={"id": "a/b"})
        return httpx.Response(201, json={"ok": True, "got": json.loads(req.content)})

    c = rest(h)
    r = c.call("get_lead", {"id": "a/b", "expand": True})
    assert r.data == {"id": "a/b"} and "GET" in r.source
    assert seen[0].url.raw_path.startswith(b"/v1/leads/a%2Fb")
    assert seen[0].url.params["expand"] == "true"
    r = c.call("create_lead", {"name": "Ana", "value": 10.5})
    assert r.data["got"] == {"name": "Ana", "value": 10.5}


def test_rest_param_validation():
    c = rest(lambda r: httpx.Response(200, json={}))
    with pytest.raises(ConnectorError, match="não permitidos"):
        c.call("get_lead", {"id": "1", "admin": True})
    with pytest.raises(ConnectorError, match="obrigatório"):
        c.call("get_lead", {})
    with pytest.raises(ConnectorError, match="tipo"):
        c.call("create_lead", {"name": 5})
    with pytest.raises(ConnectorError, match="tipo"):
        c.call("create_lead", {"name": "x", "value": True})


def test_rest_host_escape_blocked():
    called = []
    c = rest(lambda r: called.append(r) or httpx.Response(200))
    with pytest.raises(ConnectorError, match="fora do host"):
        c.call("escape", {})
    # path params are encoded, so they cannot inject a new host or path segment either
    c2 = rest(lambda r: called.append(r) or httpx.Response(200, json={}))
    c2.call("get_lead", {"id": "../../@evil.example.net"})
    assert called[-1].url.host == "api.example.com"
    assert len(called) == 1


def test_rest_text_response_truncated():
    c = rest(lambda r: httpx.Response(200, text="x" * 30_000))
    assert len(c.call("get_lead", {"id": "1"}).data) == 20_000


def test_rest_validate_config():
    assert RestApiConnector.validate_config({**REST_CFG, "endpoints": {"a": ENDPOINTS["get_lead"]}})
    bad = [
        {"endpoints": ENDPOINTS},  # missing base_url
        {"base_url": "ftp://x", "endpoints": ENDPOINTS},
        {"base_url": "https://a.com", "endpoints": {}},
        {"base_url": "https://a.com", "endpoints": {"x": {"method": "DELETE", "path": "/x"}}},
        {"base_url": "https://a.com", "endpoints": {"x": {"path": "x"}}},
        {"base_url": "https://a.com", "endpoints": {"x": {"path": "/x", "level": 9}}},
        {"base_url": "https://a.com", "endpoints": {"x": {"path": "/x", "params": {"p": {"type": "blob"}}}}},
        {"base_url": "https://a.com", "endpoints": {"x": {"path": "/x", "params": {"p": {"in": "path"}}}}},
    ]
    for cfg in bad:
        with pytest.raises(ValueError):
            RestApiConnector.validate_config(cfg)


def test_rest_health():
    assert rest(lambda r: httpx.Response(200)).health().status == "healthy"
    assert rest(lambda r: httpx.Response(401)).health().status == "degraded"
    assert rest(lambda r: httpx.Response(503)).health().status == "down"
    seen = []
    rest(lambda r: seen.append(r) or httpx.Response(200), {**REST_CFG, "health_path": "/ping"}).health()
    assert seen[0].url.path == "/v1/ping"


def test_rest_private_destination_blocked(monkeypatch):
    monkeypatch.setattr("app.connectors.net.socket.getaddrinfo",
                        lambda host, port, *a, **k: [(2, 1, 6, "", ("10.0.0.5", port))])
    with pytest.raises(ConnectorError, match="privada"):
        rest(lambda r: httpx.Response(200)).call("get_lead", {"id": "1"})


# ---------------- PostgreSQL ----------------
PG_CFG = {"queries": {
    "positivo": {"sql": "SELECT 1 AS n, %(x)s::int AS x, now()::date AS d, 1.5::numeric AS v "
                        "WHERE %(x)s::int > 0",
                 "description": "teste", "params": {"x": {"type": "integer", "required": True}}},
    "serie": {"sql": "SELECT g FROM generate_series(1, 50) g;", "max_rows": 10},
}}


def test_pg_validate_config_rejects_writes():
    PostgresSqlConnector.validate_config(PG_CFG)
    for sql in ["WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x",
                "DELETE FROM t", "SELECT 1; DROP TABLE t", "UPDATE t SET a=1",
                "SELECT 1 /* ; */ ; SELECT 2", "select * from t for update"]:
        with pytest.raises(ValueError):
            PostgresSqlConnector.validate_config({"queries": {"q": {"sql": sql}}})
    with pytest.raises(ValueError):
        PostgresSqlConnector.validate_config(
            {"queries": {"q": {"sql": "SELECT 1", "params": {"p": {"type": "x"}}}}})
    with pytest.raises(ValueError):
        PostgresSqlConnector.validate_config({})


def test_pg_named_query_real_db(private_connectors):
    c = PostgresSqlConnector("crm-db", PG_CFG, TEST_DSN)
    caps = c.list_capabilities()
    assert {cap.level for cap in caps.values()} == {1}
    r = c.call("positivo", {"x": 3})
    assert r.data[0]["n"] == 1 and r.data[0]["x"] == 3
    assert isinstance(r.data[0]["d"], str) and r.data[0]["v"] == "1.5"
    assert c.call("positivo", {"x": -1}).data == []
    r = c.call("serie", {})
    assert len(r.data) == 10 and "primeiras 10" in r.source
    with pytest.raises(ConnectorError):
        c.call("positivo", {"x": "3"})
    with pytest.raises(ConnectorError):
        c.call("positivo", {"x": 1, "y": 2})
    with pytest.raises(ConnectorError):
        c.call("livre", {"sql": "SELECT 1"})
    assert c.health().status == "healthy"
    assert PostgresSqlConnector("x", PG_CFG, None).health().status == "unconfigured"


def test_pg_read_only_enforced(private_connectors):
    with psycopg.connect(TEST_DSN, autocommit=True) as a:
        a.execute("CREATE SEQUENCE IF NOT EXISTS phase3_ro_seq")
    c = PostgresSqlConnector("crm-db", PG_CFG, TEST_DSN)
    # Session/server-side functions are refused when the query is configured (Fase 7).
    for sql in ["SELECT nextval('phase3_ro_seq') AS n", "SELECT set_config('x.y', '1', false)",
                'SELECT "set_config"(\'a.b\', \'1\', true)', "SELECT * FROM dblink('h', 'q') AS t(a int)",
                "SELECT pg_read_file('/etc/passwd')", "SELECT pg_sleep(30)", "SELECT $q$x$q$"]:
        with pytest.raises(ValueError, match="não permitida"):
            PostgresSqlConnector.validate_config({"queries": {"q": {"sql": sql}}})
    assert c.call("positivo", {"x": 1}).data
    # A write smuggled into the stored config (bypassing validation) is still refused at invoke time.
    c2 = PostgresSqlConnector("crm-db", {"queries": {"w": {"sql": "WITH x AS (INSERT INTO t VALUES (1)) "
                                                                  "SELECT 1"}}}, TEST_DSN)
    with pytest.raises(ConnectorError):
        c2.call("w", {})


# ---------------- MCP ----------------
class FakeMcp:
    """Minimal Streamable HTTP MCP server: SSE for tools/list, JSON for the rest, 2 pages of tools."""

    def __init__(self, sse=True):
        self.sse, self.requests = sse, []

    def __call__(self, req: httpx.Request):
        self.requests.append(req)
        msg = json.loads(req.content)
        assert req.headers["MCP-Protocol-Version"] == "2025-06-18"
        assert "text/event-stream" in req.headers["Accept"]
        if "id" not in msg:
            return httpx.Response(202)
        m, p = msg["method"], msg.get("params") or {}
        if m == "initialize":
            assert p["clientInfo"]["name"] == "mascote"
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": msg["id"], "result": {
                "protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}},
                headers={"Mcp-Session-Id": "sess-1"})
        assert req.headers.get("Mcp-Session-Id") == "sess-1"
        if m == "tools/list":
            if p.get("cursor") == "page2":
                res = {"tools": [{"name": "delete_all", "description": "perigoso",
                                  "inputSchema": {"type": "object"}}]}
            else:
                res = {"tools": [{"name": "search", "description": "busca",
                                  "inputSchema": {"type": "object",
                                                  "properties": {"q": {"type": "string"}}}}],
                       "nextCursor": "page2"}
            body = {"jsonrpc": "2.0", "id": msg["id"], "result": res}
            if self.sse:
                notif = json.dumps({"jsonrpc": "2.0", "method": "notifications/progress", "params": {}})
                text = f"event: message\ndata: {notif}\n\nevent: message\ndata: {json.dumps(body)}\n\n"
                return httpx.Response(200, text=text, headers={"Content-Type": "text/event-stream"})
            return httpx.Response(200, json=body)
        if m == "tools/call":
            if p["name"] == "boom":
                return httpx.Response(200, json={"jsonrpc": "2.0", "id": msg["id"], "result": {
                    "isError": True, "content": [{"type": "text", "text": "falhou"}]}})
            if p["name"] == "rpcerr":
                return httpx.Response(200, json={"jsonrpc": "2.0", "id": msg["id"],
                                                 "error": {"code": -32602, "message": "argumento inválido"}})
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": msg["id"], "result": {
                "content": [{"type": "text", "text": "a"}, {"type": "image", "data": "..."},
                            {"type": "text", "text": "b"}], "structuredContent": {"hits": 2}}})
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": msg["id"], "error": {"message": "?"}})


MCP_URL = "https://mcp.example.com/mcp"


def test_mcp_fetch_tools_sse_and_pagination():
    srv = FakeMcp(sse=True)
    c = McpConnector("ext", {"url": MCP_URL}, "tok", transport=mock(srv))
    tools = c.fetch_tools()
    assert [t["name"] for t in tools] == ["search", "delete_all"]
    assert tools[0]["input_schema"]["properties"]["q"]["type"] == "string"
    methods = [json.loads(r.content)["method"] for r in srv.requests]
    assert methods == ["initialize", "notifications/initialized", "tools/list", "tools/list"]
    assert srv.requests[0].headers["Authorization"] == "Bearer tok"


def test_mcp_merge_catalog_defaults():
    old = [{"name": "search", "enabled": True, "level": 1}, {"name": "gone", "enabled": True, "level": 1}]
    new = [{"name": "search", "description": "busca v2"}, {"name": "delete_all", "description": "x"}]
    merged = {t["name"]: t for t in McpConnector.merge_catalog(old, new)}
    assert set(merged) == {"search", "delete_all"}
    assert merged["search"]["enabled"] is True and merged["search"]["level"] == 1
    assert merged["search"]["description"] == "busca v2"
    assert merged["delete_all"]["enabled"] is False and merged["delete_all"]["level"] == 3


def test_mcp_disabled_tools_hidden_and_invoke():
    tools = [{"name": "search", "enabled": True, "level": 1, "description": "busca"},
             {"name": "delete_all", "enabled": False, "level": 4},
             {"name": "boom", "enabled": True, "level": 1}, {"name": "rpcerr", "enabled": True, "level": 2}]
    c = McpConnector("ext", {"url": MCP_URL, "tools": tools}, None, transport=mock(FakeMcp(sse=False)))
    assert set(c.list_capabilities()) == {"search", "boom", "rpcerr"}
    with pytest.raises(ConnectorError, match="não habilitada"):
        c.call("delete_all", {})
    r = c.call("search", {"q": "x"})
    assert r.data == {"text": "a\nb", "structured": {"hits": 2}} and "MCP ext" in r.source
    with pytest.raises(ConnectorError, match="falhou"):
        c.call("boom", {})
    with pytest.raises(ConnectorError, match="argumento inválido"):
        c.call("rpcerr", {})


def test_mcp_health_and_config():
    assert McpConnector("ext", {}, None).health().status == "unconfigured"
    assert McpConnector("ext", {"url": MCP_URL}, None, transport=mock(FakeMcp())).health().status == "healthy"
    assert McpConnector("ext", {"url": MCP_URL}, None,
                        transport=mock(lambda r: httpx.Response(500))).health().status == "down"
    with pytest.raises(ValueError):
        McpConnector.validate_config({"url": "mcp.example.com"})
    with pytest.raises(ValueError):
        McpConnector.validate_config({"url": MCP_URL, "tools": "nope"})


def test_mcp_sse_parse_ignores_other_ids():
    body = ('data: {"jsonrpc":"2.0","id":99,"result":{"x":1}}\n\n'
            'data: {"jsonrpc":"2.0","id":7,\ndata: "result":{"ok":true}}\n\n')
    r = httpx.Response(200, text=body, headers={"Content-Type": "text/event-stream"})
    assert McpConnector._parse(r, 7) == {"ok": True}
    assert urlparse(MCP_URL).hostname == "mcp.example.com"
