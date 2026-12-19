-- Mascote 001: foundation — tenants, identity, RBAC, sessions, audit.
-- Runs as the schema owner. The API connects as `mascote_app` (no BYPASSRLS, not owner),
-- so every tenant-scoped table is protected by FORCE ROW LEVEL SECURITY.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;

-- Current tenant for this transaction (set with set_config('app.tenant_id', ..., true)).
-- Returns NULL when unset, which makes every RLS predicate false (fail closed).
CREATE OR REPLACE FUNCTION mascote_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name        text NOT NULL,
  locale      text NOT NULL DEFAULT 'pt-BR',
  timezone    text NOT NULL DEFAULT 'America/Sao_Paulo',
  branding    jsonb NOT NULL DEFAULT '{}'::jsonb,
  ai_config   jsonb NOT NULL DEFAULT '{}'::jsonb,   -- provider/model defaults (no secrets)
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE departments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  name            text NOT NULL,
  description     text NOT NULL DEFAULT '',
  manager_user_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  email          text NOT NULL,
  name           text NOT NULL,
  password_hash  text NOT NULL,
  department_id  uuid REFERENCES departments(id),
  job_title      text NOT NULL DEFAULT '',
  phone          text,                          -- for notification channels (e.g. WhatsApp)
  is_active      boolean NOT NULL DEFAULT true,
  failed_logins  int NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);
ALTER TABLE departments ADD CONSTRAINT departments_manager_fk
  FOREIGN KEY (manager_user_id) REFERENCES users(id);

-- Roles carry a list of permission strings (catalog lives in app/core/permissions.py).
CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  permissions  text[] NOT NULL DEFAULT '{}',
  is_system    boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, name)
);

CREATE TABLE user_roles (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role_id    uuid NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  ip          text,
  user_agent  text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Append-only audit trail. mascote_app gets INSERT/SELECT only (see grants).
CREATE TABLE audit_log (
  id             bigserial PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  at             timestamptz NOT NULL DEFAULT now(),
  actor_type     text NOT NULL CHECK (actor_type IN ('user','agent','system')),
  actor_user_id  uuid,
  actor_agent_id uuid,
  action         text NOT NULL,
  resource       text NOT NULL DEFAULT '',
  outcome        text NOT NULL CHECK (outcome IN ('success','denied','error','pending')),
  details        jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id     text
);
CREATE INDEX audit_tenant_at_idx ON audit_log (tenant_id, at DESC);

-- Tenant lookup before a tenant context exists (login screen / login).
-- SECURITY DEFINER so it can read `tenants` without exposing the whole table.
CREATE OR REPLACE FUNCTION mascote_resolve_tenant(p_slug text)
RETURNS TABLE (id uuid, slug text, name text, branding jsonb, locale text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.slug, t.name, t.branding, t.locale, t.timezone
  FROM tenants t WHERE t.slug = p_slug AND t.is_active
$$;

-- ---------- Row Level Security ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['departments','users','roles','user_roles','sessions','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
                     USING (tenant_id = mascote_current_tenant())
                     WITH CHECK (tenant_id = mascote_current_tenant())$p$, t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = mascote_current_tenant())
  WITH CHECK (id = mascote_current_tenant());
