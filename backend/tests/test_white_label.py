"""Phase 6: platform console, tenant onboarding, invites, users/roles/agents admin, custom domains."""
import psycopg
import pytest

from app.core.security import hash_password
from tests.conftest import login
from tests.test_automation import db, uid

OP_PW = "operador-teste-2026"


@pytest.fixture(scope="module")
def operator_email():
    email = "ops@plataforma.test"
    with psycopg.connect("postgresql:///mascote_test") as c:
        c.execute("INSERT INTO platform_operators (email, name, password_hash) VALUES (%s,'Operadora',%s) "
                  "ON CONFLICT (email) DO NOTHING", (email, hash_password(OP_PW)))
    return email


@pytest.fixture
def op(client, operator_email):
    r = client.post("/api/platform/auth/login", json={"email": operator_email, "password": OP_PW},
                    headers={"X-Mascote-Client": "api"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _token(url: str) -> str:
    assert url.startswith("/convite#")
    return url.split("#", 1)[1]


def _onboard(client, op, slug="nimbus", depts=("Vendas", "Suporte")):
    r = client.post("/api/platform/tenants", headers=op, json={
        "name": "Nimbus Logística (fictícia)", "slug": slug, "timezone": "America/Manaus",
        "branding": {"assistant_name": "Nina", "primary_color": "#0ea5e9", "accent_color": "#f59e0b"},
        "departments": list(depts), "template": "padrao",
        "owner": {"name": "Olga Dona", "email": f"dona@{slug}.test"}})
    assert r.status_code == 201, r.text
    return r.json()


# ---------------- platform console ----------------
def test_platform_and_tenant_tokens_are_not_interchangeable(client, op, aurora_owner):
    assert client.get("/api/me", headers=op).status_code == 401
    assert client.get("/api/platform/me", headers=aurora_owner).status_code == 401
    assert client.get("/api/platform/tenants", headers=aurora_owner).status_code == 401
    client.cookies.clear()  # the test client keeps the operator cookie from login
    assert client.get("/api/platform/tenants").status_code == 401
    bad = client.post("/api/platform/auth/login", json={"email": "ops@plataforma.test", "password": "errada"})
    assert bad.status_code == 401


def test_platform_reads_only_metadata(client, op):
    tenants = client.get("/api/platform/tenants", headers=op).json()
    aurora = next(t for t in tenants if t["slug"] == "aurora")
    assert set(aurora) == {"id", "slug", "name", "is_active", "suspended_reason", "created_at", "users_total",
                           "users_active_30d", "last_activity_at", "domains_verified", "owner_pending"}
    # the app role itself cannot read operator tables
    with psycopg.connect("postgresql:///mascote_test") as c:
        c.execute("SET ROLE mascote_app")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("SELECT password_hash FROM platform_operators")


def test_onboarding_creates_isolated_tenant_with_owner_invite(client, op):
    out = _onboard(client, op)
    assert out["tenant"]["owner_pending"] is True and out["owner_invite_url"].startswith("/convite#")
    tok = _token(out["owner_invite_url"])
    # the owner cannot log in before accepting (no password exists)
    r = client.post("/api/auth/login", json={"tenant_slug": "nimbus", "email": "dona@nimbus.test",
                                             "password": "qualquer-coisa-123"})
    assert r.status_code == 401
    info = client.post("/api/public/invites/lookup", json={"token": tok}).json()
    assert info["assistant_name"] == "Nina" and info["email"] == "dona@nimbus.test"
    assert client.post("/api/public/invites/accept", json={"token": tok, "password": "curta"}).status_code == 422
    acc = client.post("/api/public/invites/accept", json={"token": tok, "password": "senha-forte-nimbus"})
    assert acc.json() == {"ok": True, "tenant_slug": "nimbus"}
    assert client.post("/api/public/invites/accept", json={"token": tok, "password": "outra-senha-123"}).status_code == 404
    owner = login(client, "nimbus", "dona@nimbus.test", "senha-forte-nimbus")
    agents = client.get("/api/agents", headers=owner).json()
    assert {a["kind"] for a in agents} == {"executive", "manager"} and len(agents) == 3
    assert {d["name"] for d in client.get("/api/departments", headers=owner).json()} == {"Vendas", "Suporte"}
    # nothing from other tenants leaked into the new one
    assert client.get("/api/memory/documents", headers=owner).json() == []
    assert all(t["slug"] != "aurora" for t in [client.get("/api/me", headers=owner).json()["tenant"]])
    tenants = client.get("/api/platform/tenants", headers=op).json()
    assert next(t for t in tenants if t["slug"] == "nimbus")["owner_pending"] is False
    assert client.post(f"/api/platform/tenants/{out['tenant']['id']}/owner-invite", headers=op).status_code == 409
    # duplicate and reserved slugs
    dup = client.post("/api/platform/tenants", headers=op, json={
        "name": "Xis", "slug": "nimbus", "owner": {"name": "Ze", "email": "z@x.test"}})
    assert dup.status_code == 409
    res = client.post("/api/platform/tenants", headers=op, json={
        "name": "Xis", "slug": "api", "owner": {"name": "Ze", "email": "z@x.test"}})
    assert res.status_code == 422
    actions = [a["action"] for a in client.get("/api/platform/audit", headers=op).json()]
    assert "tenant.create" in actions


def test_suspension_blocks_sessions_login_and_work(client, op):
    out = _onboard(client, op, slug="borealis", depts=())
    tok = _token(out["owner_invite_url"])
    client.post("/api/public/invites/accept", json={"token": tok, "password": "senha-forte-borealis"})
    owner = login(client, "borealis", "dona@borealis.test", "senha-forte-borealis")
    tid = out["tenant"]["id"]
    assert client.post(f"/api/platform/tenants/{tid}/suspend", headers=op, json={"reason": "inadimplência"}
                       ).json()["is_active"] is False
    assert client.get("/api/me", headers=owner).status_code == 401
    r = client.post("/api/auth/login", json={"tenant_slug": "borealis", "email": "dona@borealis.test",
                                             "password": "senha-forte-borealis"})
    assert r.status_code == 401
    assert db("SELECT count(*) FROM mascote_tenants_with_work('schedule') WHERE tenant_id=%s", (tid,))[0] == 0
    client.post(f"/api/platform/tenants/{tid}/reactivate", headers=op)
    login(client, "borealis", "dona@borealis.test", "senha-forte-borealis")


# ---------------- users / invites ----------------
def test_user_invite_and_admin_guards(client, aurora_owner):
    r = client.post("/api/users", headers=aurora_owner, json={
        "name": "Nova Pessoa", "email": "convidada@aurora.test", "invite": True, "roles": ["employee"]})
    assert r.status_code == 201 and r.json()["invite_url"].startswith("/convite#")
    users = {u["email"]: u for u in client.get("/api/users", headers=aurora_owner).json()}
    assert users["convidada@aurora.test"]["status"] == "invited"
    both = client.post("/api/users", headers=aurora_owner, json={
        "name": "X Y", "email": "xy@aurora.test", "invite": True, "password": "senha-qualquer-1"})
    assert both.status_code == 422
    # new invite revokes the previous one
    old = _token(r.json()["invite_url"])
    new = client.post(f"/api/users/{r.json()['id']}/invite", headers=aurora_owner).json()
    assert client.post("/api/public/invites/lookup", json={"token": old}).status_code == 404
    assert client.post("/api/public/invites/lookup", json={"token": _token(new['invite_url'])}).status_code == 200
    # cannot deactivate yourself; cannot remove the last owner
    me = uid("owner@aurora.test")
    assert client.patch(f"/api/users/{me}", headers=aurora_owner, json={"is_active": False}).status_code == 409
    assert client.patch(f"/api/users/{me}", headers=aurora_owner, json={"roles": ["manager"]}).status_code == 409
    # deactivation ends sessions
    colab = login(client, "aurora", "colab@aurora.test")
    cid = uid("colab@aurora.test")
    assert client.patch(f"/api/users/{cid}", headers=aurora_owner, json={"is_active": False}).status_code == 200
    assert client.get("/api/me", headers=colab).status_code == 401
    client.patch(f"/api/users/{cid}", headers=aurora_owner, json={"is_active": True})


def test_manager_cannot_escalate(client, aurora_owner):
    com = login(client, "aurora", "comercial@aurora.test")
    # managers lack users.manage / roles.manage entirely
    assert client.patch(f"/api/users/{uid('colab@aurora.test')}", headers=com, json={"roles": ["owner"]}
                        ).status_code == 403
    assert client.post("/api/roles", headers=com, json={"name": "x", "permissions": []}).status_code == 403
    # a custom admin with users.manage but not audit.read cannot hand out audit.read
    tenant = db("SELECT id FROM tenants WHERE slug='aurora'")[0]
    r = client.post("/api/roles", headers=aurora_owner, json={
        "name": "rh", "description": "Recursos humanos", "permissions": ["users.read", "users.manage"]})
    assert r.status_code == 201, r.text
    rh_user = client.post("/api/users", headers=aurora_owner, json={
        "name": "Pessoa RH", "email": "rh@aurora.test", "password": "senha-rh-aurora-1", "roles": ["rh"]})
    assert rh_user.status_code == 201
    rh = login(client, "aurora", "rh@aurora.test", "senha-rh-aurora-1")
    assert client.patch(f"/api/users/{uid('colab@aurora.test')}", headers=rh, json={"roles": ["manager"]}
                        ).status_code == 403
    # and cannot touch an owner
    assert client.patch(f"/api/users/{uid('owner@aurora.test')}", headers=rh, json={"name": "Hack"}
                        ).status_code == 403
    sys_role = next(x for x in client.get("/api/roles", headers=aurora_owner).json() if x["name"] == "owner")
    assert client.patch(f"/api/roles/{sys_role['id']}", headers=aurora_owner,
                        json={"permissions": []}).status_code == 409
    assert client.post("/api/roles", headers=aurora_owner, json={"name": "x1", "permissions": ["root.all"]}
                       ).status_code == 422
    assert tenant


# ---------------- agents ----------------
def test_agent_crud_limits(client, aurora_owner):
    meta = client.get("/api/agents/meta", headers=aurora_owner).json()
    assert meta["max_autonomy"] == 2 and any(t["name"] == "connector:*" for t in meta["tools"])
    dept = client.get("/api/departments", headers=aurora_owner).json()[0]["id"]
    base = {"name": "Especialista de Contratos", "kind": "specialist", "tools": ["search_memory"],
            "instructions": "Analise contratos citando a cláusula."}
    assert client.post("/api/agents", headers=aurora_owner, json={**base, "autonomy_level": 3}).status_code == 422
    assert client.post("/api/agents", headers=aurora_owner, json={**base, "tools": ["rm_rf"]}).status_code == 422
    assert client.post("/api/agents", headers=aurora_owner,
                       json={**base, "name": "Gestor X", "kind": "manager"}).status_code == 422
    a = client.post("/api/agents", headers=aurora_owner, json={**base, "department_id": dept})
    assert a.status_code == 201, a.text
    off = client.patch(f"/api/agents/{a.json()['id']}", headers=aurora_owner, json={"is_active": False}).json()
    assert off["is_active"] is False
    com = login(client, "aurora", "comercial@aurora.test")
    assert client.post("/api/agents", headers=com, json={**base, "name": "Outro"}).status_code == 403


# ---------------- domains ----------------
def test_custom_domain_verification_and_host_login(client, aurora_owner, vertice_owner, monkeypatch):
    from app.api import admin_routes
    records: dict[str, list[str]] = {}
    monkeypatch.setattr(admin_routes, "lookup_txt", lambda name: records.get(name, []))
    for bad in ("localhost", "http://x.com", "intranet.local", "1.2.3.4", "a"):
        assert client.post("/api/settings/domains", headers=aurora_owner, json={"domain": bad}).status_code == 422
    d = client.post("/api/settings/domains", headers=aurora_owner, json={"domain": "lia.aurora-imoveis.com.br"}).json()
    assert d["status"] == "pending"
    failed = client.post(f"/api/settings/domains/{d['id']}/verify", headers=aurora_owner).json()
    assert failed["status"] == "failed" and failed["last_error"]
    # another tenant may claim it too (pending), but cannot verify once aurora owns it
    v = client.post("/api/settings/domains", headers=vertice_owner, json={"domain": "lia.aurora-imoveis.com.br"}).json()
    records[d["txt_name"]] = [d["txt_value"], v["txt_value"]]
    ok = client.post(f"/api/settings/domains/{d['id']}/verify", headers=aurora_owner).json()
    assert ok["status"] == "verified"
    stolen = client.post(f"/api/settings/domains/{v['id']}/verify", headers=vertice_owner).json()
    assert stolen["status"] == "failed"
    assert client.post("/api/settings/domains", headers=vertice_owner,
                       json={"domain": "outro.aurora-imoveis.com.br"}).status_code == 201
    b = client.get("/api/public/branding", params={"host": "LIA.aurora-imoveis.com.br"}).json()
    assert b["tenant_slug"] == "aurora" and b["assistant_name"] == "Lia"
    assert client.get("/api/public/branding", params={"host": "nao-existe.com"}).status_code == 404
    client.post(f"/api/settings/domains/{d['id']}/remove", headers=aurora_owner)
    assert client.get("/api/public/branding", params={"host": "lia.aurora-imoveis.com.br"}).status_code == 404


def test_dns_txt_parser_roundtrip(monkeypatch):
    """The stdlib resolver parses a real-shaped TXT answer (multi-string, compressed name)."""
    import struct

    from app.core import dns_txt

    def fake_socket(*a, **k):
        class S:
            def __enter__(self): return self
            def __exit__(self, *e): return False
            def settimeout(self, t): pass
            def sendto(self, q, addr): self.q = q
            def recvfrom(self, n):
                qid = struct.unpack(">H", self.q[:2])[0]
                question = self.q[12:]
                rdata = bytes([len(b"mascote-")]) + b"mascote-" + bytes([len(b"verify")]) + b"verify"
                ans = b"\xc0\x0c" + struct.pack(">HHIH", 16, 1, 60, len(rdata)) + rdata
                return struct.pack(">HHHHHH", qid, 0x8180, 1, 1, 0, 0) + question + ans, None
        return S()
    monkeypatch.setattr(dns_txt.socket, "socket", fake_socket)
    assert dns_txt.lookup_txt("_mascote-verify.example.com") == ["mascote-verify"]


# ---------------- onboarding checklist ----------------
def test_onboarding_checklist_reflects_real_state(client, aurora_owner):
    ob = client.get("/api/onboarding", headers=aurora_owner).json()
    steps = {s["key"]: s for s in ob["steps"]}
    assert steps["departments"]["done"] and steps["users"]["done"]
    real = db("SELECT count(*) FROM integrations i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='aurora' "
              "AND i.enabled AND i.status='healthy' AND i.kind <> 'demo_business'")[0]
    assert steps["integration"]["done"] is (real > 0)  # the fictitious demo connector never counts
    assert steps["domain"]["optional"] is True and ob["total"] == 7
    colab = login(client, "aurora", "colab@aurora.test")
    assert client.get("/api/onboarding", headers=colab).status_code == 403


# ---------------- security review #5 regressions ----------------
def test_reinvite_cannot_take_over_higher_privileged_pending_user(client, aurora_owner):
    client.post("/api/roles", headers=aurora_owner, json={"name": "rh2", "permissions": ["users.read", "users.manage"]})
    client.post("/api/users", headers=aurora_owner, json={
        "name": "Pessoa RH Dois", "email": "rh2@aurora.test", "password": "senha-rh2-aurora", "roles": ["rh2"]})
    pending = client.post("/api/users", headers=aurora_owner, json={
        "name": "Futura Dona", "email": "futura@aurora.test", "invite": True, "roles": ["owner"]}).json()
    rh = login(client, "aurora", "rh2@aurora.test", "senha-rh2-aurora")
    assert client.post(f"/api/users/{pending['id']}/invite", headers=rh).status_code == 403
    # the legitimate invite is still valid
    assert client.post("/api/public/invites/lookup", json={"token": _token(pending['invite_url'])}).status_code == 200


def test_pending_owner_does_not_count_and_operator_cannot_reenter_established_tenant(client, op, aurora_owner):
    me = uid("owner@aurora.test")
    # aurora has a pending (never activated) owner invite from the previous test or this one
    client.post("/api/users", headers=aurora_owner, json={
        "name": "Outra Futura", "email": "futura2@aurora.test", "invite": True, "roles": ["owner"]})
    assert client.patch(f"/api/users/{me}", headers=aurora_owner, json={"roles": ["manager"]}).status_code == 409
    aurora = next(t for t in client.get("/api/platform/tenants", headers=op).json() if t["slug"] == "aurora")
    assert client.post(f"/api/platform/tenants/{aurora['id']}/owner-invite", headers=op).status_code == 409


def test_specialist_respects_department(client, aurora_owner):
    depts = client.get("/api/departments", headers=aurora_owner).json()
    colab_dept = db("SELECT department_id FROM users WHERE email='colab@aurora.test'")[0]
    other = next(d["id"] for d in depts if str(d["id"]) != str(colab_dept))
    a = client.post("/api/agents", headers=aurora_owner, json={
        "name": "Especialista Restrito", "kind": "specialist", "department_id": other,
        "instructions": "Somente para o departamento."}).json()
    colab = login(client, "aurora", "colab@aurora.test")
    r = client.post("/api/assistant/chat", headers=colab, json={"message": "oi", "agent_id": a["id"]})
    assert r.status_code == 403


def test_dns_malformed_answers_are_errors(monkeypatch):
    import struct

    from app.core import dns_txt

    def answer(body):
        def fake_socket(*a, **k):
            class S:
                def __enter__(self): return self
                def __exit__(self, *e): return False
                def settimeout(self, t): pass
                def sendto(self, q, addr): self.q = q
                def recvfrom(self, n):
                    qid = struct.unpack(">H", self.q[:2])[0]
                    return body(qid, self.q[12:]), None
            return S()
        return fake_socket
    cases = [
        lambda qid, q: struct.pack(">HHHHHH", qid, 0x8180, 1, 1, 0, 0) + q + b"\xc0\x0c\x00",  # truncated RR
        lambda qid, q: struct.pack(">HHHHHH", qid, 0x8180, 1, 1, 0, 0) + q + b"\xc0\x0c" +
        struct.pack(">HHIH", 16, 1, 60, 200) + b"\x05abc",  # rdlen beyond message
        lambda qid, q: struct.pack(">HHHHHH", qid, 0x8180, 1, 1, 0, 0) + q + b"\xc0\x0c" +
        struct.pack(">HHIH", 16, 1, 60, 3) + b"\x09ab",  # string length beyond rdata
    ]
    for c in cases:
        monkeypatch.setattr(dns_txt.socket, "socket", answer(c))
        with pytest.raises(dns_txt.DNSError):
            dns_txt.lookup_txt("_mascote-verify.example.com")


def test_public_branding_is_rate_limited(client):
    codes = [client.get("/api/public/branding", params={"host": "x.example.com"}).status_code for _ in range(65)]
    assert 429 in codes
