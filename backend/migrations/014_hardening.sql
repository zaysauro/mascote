-- Fase 7 (hardening): separate DB role for the platform console, shared rate limiter, operator TOTP,
-- periodic re-verification of custom domains, performance indexes.
-- The role mascote_platform is created (LOGIN, password) by scripts/bootstrap_db before migrations run.

-- ---------- platform console role ----------
DO $$ BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO mascote_platform', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO mascote_platform;

-- Operator TOTP (RFC 6238). The secret is encrypted by the API (Fernet, MASCOTE_CREDENTIALS_KEY);
-- last_totp_step blocks replay of a code inside its 30 s window.
ALTER TABLE platform_operators ADD COLUMN totp_secret_enc text, ADD COLUMN last_totp_step bigint;

DROP FUNCTION mascote_platform_login_lookup(text);
CREATE FUNCTION mascote_platform_login_lookup(p_email text)
RETURNS TABLE (id uuid, name text, email text, password_hash text, is_active boolean, locked boolean,
               totp_secret_enc text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.name, o.email, o.password_hash, o.is_active, coalesce(o.locked_until > now(), false),
         o.totp_secret_enc
  FROM platform_operators o WHERE o.email = lower(p_email)
$$;

-- Accepts a TOTP step once: true only if it is newer than the last accepted one.
CREATE FUNCTION mascote_platform_totp_use(p_operator uuid, p_step bigint)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH u AS (
    UPDATE platform_operators SET last_totp_step = p_step
    WHERE id = p_operator AND (last_totp_step IS NULL OR last_totp_step < p_step) RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

-- An operator may release a verified domain (lost or disputed ownership). Returns the tenant it was on.
CREATE FUNCTION mascote_platform_release_domain(p_domain text)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE tenant_domains SET removed_at = now(), last_error = 'liberado pelo operador da plataforma'
  WHERE domain = lower(p_domain) AND verified_at IS NOT NULL AND removed_at IS NULL
  RETURNING tenant_id
$$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'mascote_platform_login_lookup(text)', 'mascote_platform_login_result(uuid, boolean, int, int)',
    'mascote_platform_session_create(uuid, timestamptz, text, text)', 'mascote_platform_session_check(uuid, uuid)',
    'mascote_platform_session_revoke(uuid)', 'mascote_platform_audit(uuid, text, text, uuid, jsonb)',
    'mascote_platform_audit_list(int)', 'mascote_platform_tenants()',
    'mascote_platform_create_tenant(text, text, text, text, jsonb)',
    'mascote_platform_set_tenant_active(uuid, boolean, text)', 'mascote_platform_totp_use(uuid, bigint)',
    'mascote_platform_release_domain(text)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM mascote_app', f);   -- tenant code can no longer reach them
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mascote_platform', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION mascote_resolve_tenant(text) TO mascote_platform;  -- slug availability check

-- ---------- shared rate limiter (fixed window; works across API replicas) ----------
CREATE UNLOGGED TABLE rate_limit_hits (
  key           text NOT NULL,
  window_start  timestamptz NOT NULL,
  hits          int NOT NULL,
  PRIMARY KEY (key, window_start)
);
REVOKE ALL ON rate_limit_hits FROM PUBLIC;

CREATE FUNCTION mascote_rate_hit(p_key text, p_limit int, p_window_s int)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE w timestamptz; n int;
BEGIN
  w := to_timestamp(floor(extract(epoch FROM clock_timestamp()) / p_window_s) * p_window_s);
  INSERT INTO rate_limit_hits AS r (key, window_start, hits) VALUES (left(p_key, 200), w, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING hits INTO n;
  IF random() < 0.01 THEN
    DELETE FROM rate_limit_hits WHERE window_start < clock_timestamp() - interval '2 hours';
  END IF;
  RETURN n <= p_limit;
END $$;
REVOKE EXECUTE ON FUNCTION mascote_rate_hit(text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_rate_hit(text, int, int) TO mascote_app, mascote_platform;

-- ---------- custom domains: periodic re-verification ----------
ALTER TABLE tenant_domains ADD COLUMN check_failures int NOT NULL DEFAULT 0;

-- Which verified domains are due for a re-check (only ids; the check itself runs in the tenant's RLS context).
CREATE FUNCTION mascote_domains_due(p_every_hours int, p_limit int)
RETURNS TABLE (tenant_id uuid, domain_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.tenant_id, d.id FROM tenant_domains d JOIN tenants t ON t.id = d.tenant_id AND t.is_active
  WHERE d.verified_at IS NOT NULL AND d.removed_at IS NULL
    AND coalesce(d.last_check_at, d.verified_at) < now() - make_interval(hours => p_every_hours)
  ORDER BY coalesce(d.last_check_at, d.verified_at) LIMIT p_limit
$$;
REVOKE EXECUTE ON FUNCTION mascote_domains_due(int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_domains_due(int, int) TO mascote_app;

-- ---------- performance ----------
CREATE INDEX IF NOT EXISTS task_events_task_idx ON task_events (task_id, at);
CREATE INDEX IF NOT EXISTS tasks_tenant_created_idx ON tasks (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tasks_running_idx ON tasks (locked_at) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS tool_calls_tenant_at_idx ON tool_calls (tenant_id, at DESC);
CREATE INDEX IF NOT EXISTS tool_calls_conv_idx ON tool_calls (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_open_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS tenant_domains_check_idx ON tenant_domains (coalesce(last_check_at, verified_at))
  WHERE verified_at IS NOT NULL AND removed_at IS NULL;

-- readiness probe (/api/ready) compares applied migrations with the files shipped in the image
GRANT SELECT ON schema_migrations TO mascote_app;
