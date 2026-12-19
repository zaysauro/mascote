from tests.conftest import login


def test_login_and_me(client, aurora_owner):
    me = client.get("/api/me", headers=aurora_owner).json()
    assert me["tenant"]["slug"] == "aurora"
    assert "audit.read" in me["user"]["permissions"]
    assert me["tenant"]["branding"]["assistant_name"] == "Lia"


def test_wrong_password_and_unknown_tenant(client):
    assert client.post("/api/auth/login", json={"tenant_slug": "aurora", "email": "owner@aurora.test",
                                                "password": "nope"}).status_code == 401
    assert client.post("/api/auth/login", json={"tenant_slug": "nao-existe", "email": "a@b.test",
                                                "password": "x"}).status_code == 401
    # Same e-mail in another tenant is not valid
    assert client.post("/api/auth/login", json={"tenant_slug": "vertice", "email": "owner@aurora.test",
                                                "password": "mascote-demo-2026"}).status_code == 401


def test_cookie_session_and_logout_revokes(client):
    r = client.post("/api/auth/login", json={"tenant_slug": "Aurora", "email": "Comercial@aurora.test",
                                             "password": "mascote-demo-2026"})
    assert r.status_code == 200 and "mascote_session" in r.cookies
    assert "access_token" not in r.json()  # browsers never see the token
    assert client.get("/api/me").status_code == 200  # cookie auth
    assert client.post("/api/auth/logout").status_code == 200
    client.cookies.set("mascote_session", r.cookies["mascote_session"])  # replay the old cookie
    assert client.get("/api/me").status_code == 401


def test_lockout_after_failures(client):
    body = {"tenant_slug": "vertice", "email": "ops@vertice.test", "password": "wrong"}
    for _ in range(5):
        client.post("/api/auth/login", json=body)
    body["password"] = "mascote-demo-2026"
    assert client.post("/api/auth/login", json=body).status_code == 401  # locked


def test_employee_rbac(client):
    h = login(client, "aurora", "colab@aurora.test")
    assert client.get("/api/audit", headers=h).status_code == 403
    assert client.get("/api/users", headers=h).status_code == 403
    assert client.put("/api/settings/branding", headers=h, json={}).status_code in (403, 422)


def test_manager_cannot_escalate(client, aurora_owner):
    # owner creates a user-manager role holder; manager lacks users.manage entirely
    h = login(client, "aurora", "comercial@aurora.test")
    r = client.post("/api/users", headers=h, json={"name": "X Y", "email": "x@aurora.test",
                                                   "password": "longpassword1", "roles": ["owner"]})
    assert r.status_code == 403


def test_owner_creates_user_and_denials_are_audited(client, aurora_owner):
    r = client.post("/api/users", headers=aurora_owner, json={"name": "Nova Pessoa", "email": "nova@aurora.test",
                                                              "password": "longpassword1", "roles": ["employee"]})
    assert r.status_code == 201
    h = login(client, "aurora", "nova@aurora.test", "longpassword1")
    client.get("/api/audit", headers=h)
    actions = [(a["action"], a["outcome"]) for a in client.get("/api/audit", headers=aurora_owner).json()]
    assert ("authz.denied", "denied") in actions and ("user.create", "success") in actions


def test_branding_validation_and_public(client, aurora_owner):
    bad = {"assistant_name": "Lia", "company_name": "Aurora", "primary_color": "red", "accent_color": "#000000"}
    assert client.put("/api/settings/branding", headers=aurora_owner, json=bad).status_code == 422
    good = {**bad, "primary_color": "#112233"}
    assert client.put("/api/settings/branding", headers=aurora_owner, json=good).status_code == 200
    assert client.get("/api/public/branding/aurora").json()["primary_color"] == "#112233"
    assert client.get("/api/public/branding/zzz").status_code == 404
