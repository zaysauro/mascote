-- Mascote 013: platform console (operators), tenant onboarding/suspension, invites, custom domains.
--
-- Platform operators are NOT tenant users. Their tables are invisible to mascote_app; every access goes
-- through SECURITY DEFINER functions that return only what the platform API needs (never tenant
-- business data: conversations, memory, tasks, metrics).

-- ---------- operators ----------
CREATE TABLE platform_operators (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE CHECK (email = lower(email)),
  name           text NOT NULL,
  password_hash  text NOT NULL,
  is_active      boolean NOT NULL DEFAULT true,
  failed_logins  int NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE platform_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id  uuid NOT NULL REFERENCES platform_operators(id),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  ip           text,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE platform_audit (
  id           bigserial PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  operator_id  uuid REFERENCES platform_operators(id),
  action       text NOT NULL,
  outcome      text NOT NULL DEFAULT 'success',
  tenant_id    uuid REFERENCES tenants(id),
  details      jsonb NOT NULL DEFAULT '{}'::jsonb
);
REVOKE ALL ON platform_operators, platform_sessions, platform_audit FROM PUBLIC;
REVOKE ALL ON platform_operators, platform_sessions, platform_audit FROM mascote_app;

ALTER TABLE tenants ADD COLUMN suspended_reason text, ADD COLUMN suspended_at timestamptz;

CREATE FUNCTION mascote_platform_login_lookup(p_email text)
RETURNS TABLE (id uuid, name text, email text, password_hash text, is_active boolean, locked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.name, o.email, o.password_hash, o.is_active, coalesce(o.locked_until > now(), false)
  FROM platform_operators o WHERE o.email = lower(p_email)
$$;

CREATE FUNCTION mascote_platform_login_result(p_operator uuid, p_ok boolean, p_max int, p_lock_minutes int)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_ok THEN
    UPDATE platform_operators SET failed_logins = 0, locked_until = NULL WHERE id = p_operator;
  ELSE
    UPDATE platform_operators SET failed_logins = failed_logins + 1,
      locked_until = CASE WHEN failed_logins + 1 >= p_max THEN now() + make_interval(mins => p_lock_minutes)
                          ELSE locked_until END
    WHERE id = p_operator AND (locked_until IS NULL OR locked_until <= now());
  END IF;
END $$;

CREATE FUNCTION mascote_platform_session_create(p_operator uuid, p_expires timestamptz, p_ip text, p_ua text)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO platform_sessions (operator_id, expires_at, ip, user_agent)
  VALUES (p_operator, p_expires, left(p_ip, 80), left(p_ua, 300)) RETURNING id
$$;

CREATE FUNCTION mascote_platform_session_check(p_session uuid, p_operator uuid)
RETURNS TABLE (id uuid, name text, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.name, o.email FROM platform_sessions s JOIN platform_operators o ON o.id = s.operator_id
  WHERE s.id = p_session AND s.operator_id = p_operator AND s.revoked_at IS NULL AND s.expires_at > now()
    AND o.is_active
$$;

CREATE FUNCTION mascote_platform_session_revoke(p_session uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE platform_sessions SET revoked_at = now() WHERE id = p_session AND revoked_at IS NULL
$$;

CREATE FUNCTION mascote_platform_audit(p_operator uuid, p_action text, p_outcome text, p_tenant uuid, p_details jsonb)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO platform_audit (operator_id, action, outcome, tenant_id, details)
  VALUES (p_operator, p_action, p_outcome, p_tenant, coalesce(p_details, '{}'::jsonb))
$$;

CREATE FUNCTION mascote_platform_audit_list(p_limit int)
RETURNS TABLE (id bigint, at timestamptz, operator_name text, action text, outcome text, tenant_id uuid,
               tenant_name text, details jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.id, a.at, o.name, a.action, a.outcome, a.tenant_id, t.name, a.details
  FROM platform_audit a LEFT JOIN platform_operators o ON o.id = a.operator_id
  LEFT JOIN tenants t ON t.id = a.tenant_id ORDER BY a.id DESC LIMIT least(greatest(p_limit, 1), 500)
$$;

CREATE FUNCTION mascote_platform_create_tenant(p_slug text, p_name text, p_locale text, p_timezone text, p_branding jsonb)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO tenants (slug, name, locale, timezone, branding) VALUES (p_slug, p_name, p_locale, p_timezone, p_branding)
  RETURNING id
$$;

CREATE FUNCTION mascote_platform_set_tenant_active(p_tenant uuid, p_active boolean, p_reason text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE tenants SET is_active = p_active,
    suspended_reason = CASE WHEN p_active THEN NULL ELSE left(p_reason, 300) END,
    suspended_at = CASE WHEN p_active THEN NULL ELSE now() END
  WHERE id = p_tenant;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT p_active THEN
    UPDATE sessions SET revoked_at = now() WHERE tenant_id = p_tenant AND revoked_at IS NULL;
  END IF;
  RETURN true;
END $$;

-- ---------- invites ----------
ALTER TABLE users ADD COLUMN activated_at timestamptz;
UPDATE users SET activated_at = created_at WHERE activated_at IS NULL;
ALTER TABLE users ALTER COLUMN activated_at SET DEFAULT now();  -- invited users are inserted with NULL

CREATE TABLE user_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  user_id      uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_by_operator uuid,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id)
);
CREATE INDEX user_invites_user_idx ON user_invites (user_id);

-- Public invite lookup: tenant of a valid (unexpired, unused) invite token hash. Nothing else.
CREATE FUNCTION mascote_resolve_invite(p_token_hash text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.tenant_id FROM user_invites i JOIN tenants t ON t.id = i.tenant_id
  WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL
    AND i.expires_at > now() AND t.is_active
$$;

-- ---------- custom domains ----------
CREATE TABLE tenant_domains (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  domain          text NOT NULL CHECK (domain = lower(domain) AND length(domain) <= 253),
  txt_value       text NOT NULL,
  verified_at     timestamptz,
  last_check_at   timestamptz,
  last_error      text,
  removed_at      timestamptz,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);
-- A domain can be verified by one company only; pending claims may coexist.
CREATE UNIQUE INDEX tenant_domains_verified_uq ON tenant_domains (domain) WHERE verified_at IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX tenant_domains_claim_uq ON tenant_domains (tenant_id, domain) WHERE removed_at IS NULL;

CREATE FUNCTION mascote_domain_taken(p_domain text, p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM tenant_domains d WHERE d.domain = lower(p_domain) AND d.tenant_id <> p_tenant
                 AND d.verified_at IS NOT NULL AND d.removed_at IS NULL)
$$;

CREATE FUNCTION mascote_resolve_tenant_by_host(p_host text)
RETURNS TABLE (id uuid, slug text, name text, branding jsonb, locale text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.slug, t.name, t.branding, t.locale, t.timezone FROM tenant_domains d
  JOIN tenants t ON t.id = d.tenant_id
  WHERE d.domain = lower(p_host) AND d.verified_at IS NOT NULL AND d.removed_at IS NULL AND t.is_active
$$;

-- Tenant metadata only (counts and timestamps): no names of users, no business data.
CREATE FUNCTION mascote_platform_tenants()
RETURNS TABLE (id uuid, slug text, name text, is_active boolean, suspended_reason text, created_at timestamptz,
               users_total bigint, users_active_30d bigint, last_activity_at timestamptz, domains_verified bigint,
               owner_pending boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.slug, t.name, t.is_active, t.suspended_reason, t.created_at,
    (SELECT count(*) FROM users u WHERE u.tenant_id = t.id),
    (SELECT count(DISTINCT s.user_id) FROM sessions s WHERE s.tenant_id = t.id AND s.created_at > now() - interval '30 days'),
    (SELECT max(a.at) FROM audit_log a WHERE a.tenant_id = t.id),
    (SELECT count(*) FROM tenant_domains d WHERE d.tenant_id = t.id AND d.verified_at IS NOT NULL AND d.removed_at IS NULL),
    EXISTS (SELECT 1 FROM user_invites i JOIN user_roles ur ON ur.user_id = i.user_id JOIN roles r ON r.id = ur.role_id
            WHERE i.tenant_id = t.id AND r.name = 'owner' AND i.accepted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
                      WHERE u.tenant_id = t.id AND r.name = 'owner' AND u.is_active AND u.activated_at IS NOT NULL)
  FROM tenants t ORDER BY t.created_at DESC
$$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['user_invites','tenant_domains'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = mascote_current_tenant()) '
                   'WITH CHECK (tenant_id = mascote_current_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON user_invites, tenant_domains TO mascote_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_roles TO mascote_app;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'mascote_platform_login_lookup(text)', 'mascote_platform_login_result(uuid, boolean, int, int)',
    'mascote_platform_session_create(uuid, timestamptz, text, text)', 'mascote_platform_session_check(uuid, uuid)',
    'mascote_platform_session_revoke(uuid)', 'mascote_platform_audit(uuid, text, text, uuid, jsonb)',
    'mascote_platform_audit_list(int)', 'mascote_platform_tenants()',
    'mascote_platform_create_tenant(text, text, text, text, jsonb)',
    'mascote_platform_set_tenant_active(uuid, boolean, text)', 'mascote_resolve_invite(text)',
    'mascote_domain_taken(text, uuid)', 'mascote_resolve_tenant_by_host(text)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mascote_app', f);
  END LOOP;
END $$;
