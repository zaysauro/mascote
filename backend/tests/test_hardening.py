"""Phase 7 hardening: pinned outbound connections, response caps, platform DB role, shared rate limiter,
key rotation, operator TOTP, domain re-verification, readiness and metrics."""
import socket
import time

import httpx
import jwt
import psycopg
import pytest

from app.connectors.base import ConnectorError
from app.connectors.net import GuardedTransport
from app.core.config import get_settings
from app.core.security import hash_password, totp_code
from tests.conftest import login
from tests.test_automation import db

PUBLIC_IP = "93.184.216.34"


def _fake_dns(monkeypatch, answers):
    """answers: list of IPs returned by successive lookups (last one repeats)."""
    calls = []

    def fake(host, port, *a, **k):
        ip = answers[min(len(calls), len(answers) - 1)]
        calls.append(host)
        fam = socket.AF_INET6 if ":" in ip else socket.AF_INET
        return [(fam, socket.SOCK_STREAM, 6, "", (ip, port))]
    monkeypatch.setattr(socket, "getaddrinfo", fake)
    return calls


# ---------------- outbound: DNS rebinding + caps ----------------
def test_transport_connects_to_checked_ip_with_sni(monkeypatch):
    _fake_dns(monkeypatch, [PUBLIC_IP])
    seen = {}

    def handler(req: httpx.Request):
        seen.update(host=req.url.host, header=req.headers["host"], sni=req.extensions.get("sni_hostname"))
        return httpx.Response(200, text="ok")
    t = GuardedTransport()
    t._inner = httpx.MockTransport(handler)
    with httpx.Client(transport=t) as c:
        assert c.get("https://api.exemplo-ficticio.com/v1").text == "ok"
    assert seen == {"host": PUBLIC_IP, "header": "api.exemplo-ficticio.com", "sni": "api.exemplo-ficticio.com"}


def test_rebinding_to_private_ip_is_refused_at_connect(monkeypatch):
    from app.connectors.net import check_url
    _fake_dns(monkeypatch, [PUBLIC_IP, "169.254.169.254"])  # passes the check, then rebinds
    url = check_url("https://rebind.exemplo-ficticio.com/x")
    t = GuardedTransport()
    t._inner = httpx.MockTransport(lambda r: httpx.Response(200, text="segredo"))
    with httpx.Client(transport=t) as c, pytest.raises(ConnectorError, match="rede privada"):
        c.get(url)
    for bad in ["::ffff:127.0.0.1", "10.1.2.3", "100.64.0.1", "fd00::1"]:
        _fake_dns(monkeypatch, [bad])
        with httpx.Client(transport=t) as c, pytest.raises(ConnectorError):
            c.get("https://x.exemplo-ficticio.com/")


def test_plain_http_refused_by_transport(monkeypatch):
    _fake_dns(monkeypatch, [PUBLIC_IP])
    t = GuardedTransport()
    t._inner = httpx.MockTransport(lambda r: httpx.Response(200))
    with httpx.Client(transport=t) as c, pytest.raises(ConnectorError, match="https"):
        c.get("http://x.exemplo-ficticio.com/")


def test_response_size_is_capped():
    def chunks():  # a streamed body, like a real network response
        for _ in range(50):
            yield b"x" * 1000
    big = httpx.MockTransport(lambda r: httpx.Response(200, content=chunks()))
    with httpx.Client(transport=GuardedTransport(big, max_bytes=10_000)) as c, \
            pytest.raises(ConnectorError, match="limite"):
        c.get("https://x.exemplo-ficticio.com/")
    with httpx.Client(transport=GuardedTransport(big, max_bytes=100_000)) as c:
        assert len(c.get("https://x.exemplo-ficticio.com/").content) == 50_000


def test_sql_dsn_is_pinned_to_checked_address(monkeypatch):
    from app.connectors.postgres_sql import _check_dsn
    _fake_dns(monkeypatch, [PUBLIC_IP])
    assert _check_dsn("postgresql://u:p@crm.exemplo-ficticio.com:5432/db") == {"hostaddr": PUBLIC_IP}
    with pytest.raises(ConnectorError, match="único host"):
        _check_dsn("postgresql://u:p@a.exemplo-ficticio.com,b.exemplo-ficticio.com/db")


# ---------------- database roles ----------------
def test_platform_functions_belong_to_the_platform_role_only():
    with psycopg.connect("postgresql://mascote_app:mascote_app_dev@localhost:5432/mascote_test") as c:
        for fn in ("mascote_platform_tenants()", "mascote_platform_login_lookup('x@y.test')",
                   "mascote_platform_set_tenant_active(gen_random_uuid(), false, 'x')"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                c.execute(f"SELECT * FROM {fn}")
            c.rollback()
    with psycopg.connect("postgresql://mascote_platform:mascote_platform_dev@localhost:5432/mascote_test") as c:
        for table in ("tenants", "users", "platform_operators", "audit_log"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                c.execute(f"SELECT 1 FROM {table} LIMIT 1")
            c.rollback()
        assert c.execute("SELECT count(*) FROM mascote_platform_tenants()").fetchone()[0] >= 2


# ---------------- shared rate limiter ----------------
def test_postgres_rate_limiter_is_shared(monkeypatch):
    from app.core.ratelimit import limiter
    monkeypatch.setattr(get_settings(), "rate_limit_backend", "postgres")
    key = f"hardening-test-{time.time_ns()}"
    assert [limiter.allow(key, 3) for _ in range(4)] == [True, True, True, False]
    # the counter lives in the database: another process would see the same count
    assert db("SELECT hits FROM rate_limit_hits WHERE key=%s", (key,))[0] == 4


def test_postgres_rate_limiter_protects_login(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "rate_limit_backend", "postgres")
    codes = [client.post("/api/auth/login", json={"tenant_slug": "aurora", "email": f"x{i}@aurora.test",
                                                    "password": "errada-123"},
                         headers={"x-forwarded-for": "1.2.3.4"}).status_code for i in range(25)]
    assert 429 in codes


# ---------------- key rotation ----------------
def test_jwt_rotation_accepts_previous_secret(client, monkeypatch):
    s = get_settings()
    h = login(client, "aurora", "owner@aurora.test")
    old = s.jwt_secret
    monkeypatch.setattr(s, "jwt_secret", "nova-chave-jwt-de-teste-com-mais-de-32-caracteres")
    assert client.get("/api/me", headers=h).status_code == 401  # signed with a secret no longer trusted
    monkeypatch.setattr(s, "jwt_previous_secrets", old)
    assert client.get("/api/me", headers=h).status_code == 200
    forged = jwt.encode({"sid": "x", "tid": "y", "sub": "z", "exp": 9_999_999_999}, "outra", algorithm="HS256")
    assert client.get("/api/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401


def test_credentials_key_rotation(monkeypatch):
    from cryptography.fernet import Fernet, InvalidToken

    from app.core.security import decrypt_secret, encrypt_secret, rotate_secret
    s = get_settings()
    old, new = s.credentials_key, Fernet.generate_key().decode()
    enc = encrypt_secret("segredo-ficticio")
    monkeypatch.setattr(s, "credentials_key", f"{new},{old}")
    assert decrypt_secret(enc) == "segredo-ficticio"
    rotated = rotate_secret(enc)
    monkeypatch.setattr(s, "credentials_key", new)
    assert decrypt_secret(rotated) == "segredo-ficticio"
    with pytest.raises(InvalidToken):
        decrypt_secret(enc)


# ---------------- operator TOTP ----------------
@pytest.fixture
def mfa_operator():
    from app.core.security import encrypt_secret, totp_new_secret
    secret = totp_new_secret()
    with psycopg.connect("postgresql:///mascote_test") as c:
        c.execute("INSERT INTO platform_operators (email, name, password_hash, totp_secret_enc) "
                  "VALUES ('mfa@plataforma.test','MFA',%s,%s) ON CONFLICT (email) DO UPDATE "
                  "SET totp_secret_enc=EXCLUDED.totp_secret_enc, last_totp_step=NULL, failed_logins=0, "
                  "locked_until=NULL", (hash_password("operador-mfa-2026"), encrypt_secret(secret).hex()))
    return secret


def test_operator_totp_required_and_not_replayable(client, mfa_operator):
    body = {"email": "mfa@plataforma.test", "password": "operador-mfa-2026"}
    r = client.post("/api/platform/auth/login", json=body)
    assert r.status_code == 401 and r.headers.get("x-mascote-mfa") == "required"
    assert client.post("/api/platform/auth/login", json={**body, "totp_code": "000000"}).status_code == 401
    code = totp_code(mfa_operator, int(time.time() // 30))
    assert client.post("/api/platform/auth/login", json={**body, "totp_code": code}).status_code == 200
    assert client.post("/api/platform/auth/login", json={**body, "totp_code": code}).status_code == 401  # replay
    # a wrong password never reaches the MFA prompt
    r = client.post("/api/platform/auth/login", json={**body, "password": "errada"})
    assert r.status_code == 401 and "x-mascote-mfa" not in r.headers


def test_operator_without_totp_refused_outside_development(client, monkeypatch):
    with psycopg.connect("postgresql:///mascote_test") as c:
        c.execute("INSERT INTO platform_operators (email, name, password_hash) VALUES "
                  "('semmfa@plataforma.test','Sem MFA',%s) ON CONFLICT (email) DO NOTHING",
                  (hash_password("operador-sem-mfa-1"),))
    monkeypatch.setattr(get_settings(), "env", "production")
    r = client.post("/api/platform/auth/login", json={"email": "semmfa@plataforma.test",
                                                       "password": "operador-sem-mfa-1"})
    assert r.status_code == 403


# ---------------- custom domains ----------------
def test_domain_loses_verification_when_txt_disappears(client, aurora_owner, monkeypatch):
    from app.api import admin_routes
    from app.services import domains
    d = client.post("/api/settings/domains", headers=aurora_owner, json={"domain": "rev.aurora-ficticia.com.br"}).json()
    monkeypatch.setattr(admin_routes, "lookup_txt", lambda n: [d["txt_value"]])
    assert client.post(f"/api/settings/domains/{d['id']}/verify", headers=aurora_owner).json()["status"] == "verified"
    for i in range(3):
        with psycopg.connect("postgresql:///mascote_test") as c:
            c.execute("UPDATE tenant_domains SET last_check_at = now() - interval '2 days' WHERE id=%s", (d["id"],))
        out = domains.recheck_due(lookup=lambda n: [])
        assert out["domains_failed"] >= 1
    assert out["domains_unverified"] == 1
    assert client.get("/api/public/branding", params={"host": "rev.aurora-ficticia.com.br"}).status_code == 404
    assert "domain.unverified" in db("SELECT string_agg(action, ',') FROM audit_log WHERE action='domain.unverified'")[0]


def test_operator_can_release_a_verified_domain(client, aurora_owner, monkeypatch):
    from app.api import admin_routes
    from tests.test_white_label import OP_PW
    with psycopg.connect("postgresql:///mascote_test") as c:
        c.execute("INSERT INTO platform_operators (email, name, password_hash) VALUES ('ops2@plataforma.test',"
                  "'Ops',%s) ON CONFLICT (email) DO NOTHING", (hash_password(OP_PW),))
    op = client.post("/api/platform/auth/login", json={"email": "ops2@plataforma.test", "password": OP_PW},
                     headers={"X-Mascote-Client": "api"}).json()["access_token"]
    d = client.post("/api/settings/domains", headers=aurora_owner, json={"domain": "lib.aurora-ficticia.com.br"}).json()
    monkeypatch.setattr(admin_routes, "lookup_txt", lambda n: [d["txt_value"]])
    client.post(f"/api/settings/domains/{d['id']}/verify", headers=aurora_owner)
    h = {"Authorization": f"Bearer {op}"}
    assert client.post("/api/platform/domains/release", headers=h,
                       json={"domain": "lib.aurora-ficticia.com.br", "reason": "disputa"}).status_code == 200
    assert client.get("/api/public/branding", params={"host": "lib.aurora-ficticia.com.br"}).status_code == 404
    assert client.post("/api/platform/domains/release", headers=aurora_owner,
                       json={"domain": "x.com.br", "reason": "abc"}).status_code == 401


# ---------------- invites / observability ----------------
def test_invite_token_never_in_url_path(client):
    from app.main import app
    paths = [getattr(r, "path", "") for r in app.routes]
    assert not any("invites/{" in p for p in paths)


def test_ready_and_metrics(client, monkeypatch):
    r = client.get("/api/ready")
    assert r.status_code == 200 and r.json()["ready"] is True
    client.get("/api/health")
    assert client.get("/api/metrics").status_code == 404  # disabled without a token
    monkeypatch.setattr(get_settings(), "metrics_token", "token-de-metricas-de-teste")
    assert client.get("/api/metrics", headers={"Authorization": "Bearer errado"}).status_code == 404
    m = client.get("/api/metrics", headers={"Authorization": "Bearer token-de-metricas-de-teste"})
    assert m.status_code == 200
    assert 'mascote_http_requests_total{method="GET",route="/api/health",status="200"}' in m.text
    assert "mascote_db_up 1" in m.text and "aurora" not in m.text


def test_security_headers(client):
    r = client.get("/api/health", headers={"X-Request-ID": "abc<script>"})
    assert r.headers["content-security-policy"].startswith("default-src 'none'")
    assert r.headers["x-request-id"] != "abc<script>"  # unsafe ids are replaced


# ---------------- security review #6 regressions ----------------
def test_compressed_responses_are_refused():
    import gzip
    bomb = gzip.compress(b"\0" * 5_000_000)  # ~5 KB on the wire, 5 MB inflated
    seen = {}

    def handler(r):
        seen["ae"] = r.headers.get("accept-encoding")
        return httpx.Response(200, content=bomb, headers={"Content-Encoding": "gzip"})
    with httpx.Client(transport=GuardedTransport(httpx.MockTransport(handler), max_bytes=1_000_000)) as c, \
            pytest.raises(ConnectorError, match="comprimida"):
        c.get("https://x.exemplo-ficticio.com/")
    assert seen["ae"] == "identity"


def test_sql_escape_syntax_bypasses_refused():
    from app.connectors.postgres_sql import PostgresSqlConnector
    for sql in ["SELECT E'\\'', set_config('a.b','1',false), ''", 'SELECT U&"s\\0065t_config"(\'a.b\',\'1\',true)',
                'SELECT U&"pg\\005fsleep"(5)', "SELECT pg_catalog.set_config('a.b','1',true)"]:
        with pytest.raises(ValueError):
            PostgresSqlConnector.validate_config({"queries": {"q": {"sql": sql}}})


def test_metric_labels_are_bounded(client, monkeypatch):
    from app.core import observability
    for i in range(5):
        client.request(f"X{i}YZ", "/api/health")
    monkeypatch.setattr(get_settings(), "metrics_token", "token-de-metricas-de-teste")
    text = client.get("/api/metrics", headers={"Authorization": "Bearer token-de-metricas-de-teste"}).text
    assert "X0YZ" not in text and 'method="OTHER"' in text
    assert observability  # module imported


def test_production_rejects_weak_previous_jwt_secret(monkeypatch):
    import asyncio

    from app.main import app, lifespan
    s = get_settings()
    monkeypatch.setattr(s, "env", "production")
    monkeypatch.setattr(s, "jwt_secret", "x" * 40)
    monkeypatch.setattr(s, "jwt_previous_secrets", "curta")

    async def run():
        async with lifespan(app):
            pass
    with pytest.raises(RuntimeError, match="PREVIOUS"):
        asyncio.run(run())


def test_site_local_ipv6_blocked(monkeypatch):
    from app.connectors.net import resolve_public
    _fake_dns(monkeypatch, ["fec0::1"])
    with pytest.raises(ConnectorError):
        resolve_public("x.exemplo-ficticio.com", 443)
