"""Tenant provisioning (CLI script, or the platform console via provision_contents). A tenant is fully
described by a spec dict, so a new company is configured without touching source code."""
import json
from datetime import UTC, datetime

import psycopg
from psycopg.rows import dict_row

from app.core.permissions import DEFAULT_ROLES
from app.core.security import content_hash, hash_password

UNUSABLE_PASSWORD = "!invited"  # not a bcrypt hash: verify_password always fails
DEFAULT_BRANDING = {"assistant_name": "Mascote", "company_name": "", "logo_url": None,
                    "primary_color": "#7c5cff", "accent_color": "#22d3ee", "theme": "dark"}


def provision_tenant(admin_url: str, spec: dict) -> str:
    """spec: {slug, name, branding?, locale?, timezone?, ai_config?, departments: [..],
              users: [{email,name,password,roles,department?,job_title?}],
              agents: [{name, kind, department?, autonomy_level, tools, instructions?}],
              integrations: [{kind, name, config}], documents: [{title, content, department?, visibility?}]}"""
    with psycopg.connect(admin_url, row_factory=dict_row) as conn, conn.transaction():
        if conn.execute("SELECT 1 FROM tenants WHERE slug=%s", (spec["slug"],)).fetchone():
            raise ValueError(f"tenant '{spec['slug']}' already exists")
        branding = {**DEFAULT_BRANDING, "company_name": spec["name"], **spec.get("branding", {})}
        tid = conn.execute(
            "INSERT INTO tenants (slug, name, branding, locale, timezone, ai_config) VALUES (%s,%s,%s,%s,%s,%s) "
            "RETURNING id",
            (spec["slug"], spec["name"], json.dumps(branding), spec.get("locale", "pt-BR"),
             spec.get("timezone", "America/Sao_Paulo"), json.dumps(spec.get("ai_config", {})))).fetchone()["id"]
        conn.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tid),))
        provision_contents(conn, tid, spec)
        return str(tid)


def provision_contents(conn, tid, spec: dict) -> dict:
    """Everything inside a tenant. Runs with the tenant's RLS context already set (admin script or the
    platform API as mascote_app). Returns {"roles": {name: id}, "users": {email: id}, "departments": {...}}."""
    if True:
        roles = {}
        for rname, (desc, perms) in {**DEFAULT_ROLES, **spec.get("roles", {})}.items():
            roles[rname] = conn.execute(
                "INSERT INTO roles (tenant_id, name, description, permissions, is_system) VALUES (%s,%s,%s,%s,%s) "
                "RETURNING id", (tid, rname, desc, perms, rname in DEFAULT_ROLES)).fetchone()["id"]
        depts = {}
        for d in spec.get("departments", []):
            depts[d] = conn.execute("INSERT INTO departments (tenant_id, name) VALUES (%s,%s) RETURNING id",
                                    (tid, d)).fetchone()["id"]
        users = {}
        for u in spec.get("users", []):
            # No password = invited user: unusable hash until the invite is accepted.
            pw = hash_password(u["password"]) if u.get("password") else UNUSABLE_PASSWORD
            uid = conn.execute(
                "INSERT INTO users (tenant_id, email, name, password_hash, department_id, job_title, activated_at) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING id",
                (tid, u["email"].lower(), u["name"], pw, depts.get(u.get("department")),
                 u.get("job_title", ""), datetime.now(UTC) if u.get("password") else None)).fetchone()["id"]
            users[u["email"].lower()] = uid
            for r in u.get("roles", []):
                conn.execute("INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES (%s,%s,%s)",
                             (tid, uid, roles[r]))
            if u.get("manages"):
                conn.execute("UPDATE departments SET manager_user_id=%s WHERE id=%s", (uid, depts[u["manages"]]))
        for a in spec.get("agents", []):
            conn.execute(
                "INSERT INTO agents (tenant_id, name, kind, department_id, autonomy_level, tools, instructions) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (tid, a["name"], a["kind"], depts.get(a.get("department")), a.get("autonomy_level", 2),
                 a.get("tools", []), a.get("instructions", "")))
        for i in spec.get("integrations", []):
            conn.execute("INSERT INTO integrations (tenant_id, kind, name, config) VALUES (%s,%s,%s,%s)",
                         (tid, i["kind"], i["name"], json.dumps(i.get("config", {}))))
        for doc in spec.get("documents", []):
            conn.execute(
                "INSERT INTO documents (tenant_id, title, content, content_hash, department_id, visibility, source) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (tid, doc["title"], doc["content"], content_hash(doc["content"]), depts.get(doc.get("department")),
                 doc.get("visibility", "tenant"), doc.get("source", "seed")))
        for au in spec.get("automations", []):
            from app.automation.engine import next_fire
            creator = users[au["created_by"].lower()]
            dept = conn.execute("SELECT department_id FROM users WHERE id=%s", (creator,)).fetchone()["department_id"]
            row = conn.execute(
                "INSERT INTO automations (tenant_id, name, description, enabled, trigger, conditions, action, "
                "min_interval_minutes, requires_approval, department_id, created_by) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
                (tid, au["name"], au.get("description", ""), au.get("enabled", True), json.dumps(au["trigger"]),
                 json.dumps(au.get("conditions", [])), json.dumps(au["action"]), au.get("min_interval_minutes", 0),
                 au["action"]["type"] in ("notify", "report") and au["action"].get("channel", "dashboard") != "dashboard",
                 dept, creator)).fetchone()
            tz = conn.execute("SELECT timezone FROM tenants WHERE id=%s", (tid,)).fetchone()["timezone"]
            conn.execute("UPDATE automations SET next_run_at=%s WHERE id=%s", (next_fire(row, tz), row["id"]))
        # Indicator definitions only: values come from the first live refresh, never from the seed.
        ind_ids = {}
        for ind in spec.get("indicators", []):
            creator = users[ind["created_by"].lower()]
            dept = conn.execute("SELECT department_id FROM users WHERE id=%s", (creator,)).fetchone()["department_id"]
            integ = conn.execute("SELECT id FROM integrations WHERE name=%s", (ind["integration"],)).fetchone()["id"]
            ind_ids[ind["name"]] = conn.execute(
                "INSERT INTO indicators (tenant_id, name, unit, integration_id, capability, params, path, direction, "
                "alert, refresh_cron, max_age_minutes, department_id, created_by, next_refresh_at) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now()) RETURNING id",
                (tid, ind["name"], ind.get("unit", ""), integ, ind["capability"], json.dumps(ind.get("params", {})),
                 ind["path"], ind.get("direction", "up"), json.dumps(ind["alert"]) if ind.get("alert") else None,
                 ind.get("refresh_cron", "0 * * * *"), ind.get("max_age_minutes", 120), dept, creator)
            ).fetchone()["id"]
        for rep in spec.get("reports", []):
            creator = users[rep["created_by"].lower()]
            dept = conn.execute("SELECT department_id FROM users WHERE id=%s", (creator,)).fetchone()["department_id"]
            conn.execute("INSERT INTO reports (tenant_id, name, description, indicator_ids, include_analysis, "
                         "department_id, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                         (tid, rep["name"], rep.get("description", ""), [ind_ids[n] for n in rep["indicators"]],
                          rep.get("include_analysis", True), dept, creator))
        conn.execute("INSERT INTO audit_log (tenant_id, actor_type, action, outcome, details) "
                     "VALUES (%s,'system','tenant.provisioned','success',%s)",
                     (tid, json.dumps({"slug": spec["slug"]})))
        return {"roles": roles, "users": users, "departments": depts}
