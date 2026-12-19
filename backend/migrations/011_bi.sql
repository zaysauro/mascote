-- Mascote 011: BI — indicators with snapshot history, reports, report runs; notification links.

ALTER TABLE integrations ADD CONSTRAINT integrations_tenant_id_key UNIQUE (tenant_id, id);

CREATE TABLE indicators (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  description      text NOT NULL DEFAULT '',
  unit             text NOT NULL DEFAULT '' CHECK (length(unit) <= 12),
  integration_id   uuid NOT NULL,
  capability       text NOT NULL,
  params           jsonb NOT NULL DEFAULT '{}'::jsonb,
  path             text NOT NULL CHECK (length(path) BETWEEN 1 AND 200),
  direction        text NOT NULL DEFAULT 'up' CHECK (direction IN ('up','down')),
  alert            jsonb,
  refresh_cron     text NOT NULL DEFAULT '0 * * * *',
  max_age_minutes  int NOT NULL DEFAULT 120 CHECK (max_age_minutes BETWEEN 5 AND 44640),
  department_id    uuid,
  created_by       uuid NOT NULL,
  next_refresh_at  timestamptz,
  in_alert         boolean NOT NULL DEFAULT false,
  last_error       text,
  last_error_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES integrations(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id, id)
);
CREATE INDEX indicators_due_idx ON indicators (next_refresh_at) WHERE next_refresh_at IS NOT NULL;

-- Append-only history: every number shown in BI traces back to one of these rows.
CREATE TABLE indicator_snapshots (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  indicator_id  uuid NOT NULL,
  value         numeric NOT NULL,
  captured_at   timestamptz NOT NULL DEFAULT now(),
  source        text NOT NULL,
  period        text,
  fictitious    boolean NOT NULL DEFAULT false,
  alert         boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id, indicator_id) REFERENCES indicators(tenant_id, id)
);
CREATE INDEX indicator_snapshots_idx ON indicator_snapshots (indicator_id, captured_at DESC);

CREATE TABLE reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  name              text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  description       text NOT NULL DEFAULT '',
  indicator_ids     uuid[] NOT NULL CHECK (cardinality(indicator_ids) BETWEEN 1 AND 30),
  include_analysis  boolean NOT NULL DEFAULT true,
  agent_id          uuid,
  department_id     uuid,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES agents(tenant_id, id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id, id)
);

CREATE TABLE report_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  report_id      uuid NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','succeeded','failed')),
  trigger        text NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual','automation')),
  requested_by   uuid NOT NULL,                 -- the report runs with this user's permissions
  automation_id  uuid,
  automation_run_id uuid,
  notify         jsonb,                          -- {channel, recipients, priority} for automation runs
  content_md     text,
  data           jsonb,
  analysis_md    text,
  error          text,
  attempts       int NOT NULL DEFAULT 0,
  locked_by      text,
  locked_at      timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES reports(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, automation_id) REFERENCES automations(tenant_id, id)
);
CREATE INDEX report_runs_queue_idx ON report_runs (tenant_id, status);
CREATE INDEX report_runs_report_idx ON report_runs (report_id, created_at DESC);
-- one report run per automation run (idempotent if the automation run is retried)
CREATE UNIQUE INDEX report_runs_auto_run_uq ON report_runs (automation_run_id) WHERE automation_run_id IS NOT NULL;

ALTER TABLE notifications ADD COLUMN link text CHECK (link IS NULL OR (link ~ '^/[A-Za-z0-9/_-]*$' AND length(link) <= 200));

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['indicators','indicator_snapshots','reports','report_runs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = mascote_current_tenant()) '
                   'WITH CHECK (tenant_id = mascote_current_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON indicators, reports, report_runs TO mascote_app;
GRANT SELECT, INSERT ON indicator_snapshots TO mascote_app;     -- history is append-only
GRANT USAGE ON SEQUENCE indicator_snapshots_id_seq TO mascote_app;

CREATE OR REPLACE FUNCTION mascote_tenants_with_work(p_kind text)
RETURNS TABLE (tenant_id uuid) LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id FROM tenants t WHERE t.is_active AND CASE p_kind
    WHEN 'schedule' THEN EXISTS (SELECT 1 FROM automations a WHERE a.tenant_id = t.id AND a.enabled
                                 AND a.next_run_at <= now())
    WHEN 'events' THEN EXISTS (SELECT 1 FROM events e WHERE e.tenant_id = t.id AND e.processed_at IS NULL)
    WHEN 'runs' THEN EXISTS (SELECT 1 FROM automation_runs r WHERE r.tenant_id = t.id AND (
                               (r.status = 'pending' AND (r.run_after IS NULL OR r.run_after <= now()))
                               OR (r.status = 'running' AND r.locked_at < now() - interval '10 minutes')))
    WHEN 'notifications' THEN EXISTS (SELECT 1 FROM notifications n WHERE n.tenant_id = t.id
                               AND n.status IN ('queued','deferred')
                               AND (n.deliver_after IS NULL OR n.deliver_after <= now())
                               AND (n.locked_at IS NULL OR n.locked_at < now() - interval '10 minutes'))
    WHEN 'indicators' THEN EXISTS (SELECT 1 FROM indicators i WHERE i.tenant_id = t.id
                               AND i.next_refresh_at <= now())
    WHEN 'reports' THEN EXISTS (SELECT 1 FROM report_runs rr WHERE rr.tenant_id = t.id AND (rr.status = 'pending'
                               OR (rr.status = 'running' AND rr.locked_at < now() - interval '10 minutes')))
    ELSE false END
  ORDER BY random()
  LIMIT 200
$$;
REVOKE EXECUTE ON FUNCTION mascote_tenants_with_work(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_tenants_with_work(text) TO mascote_app;

UPDATE roles SET permissions = permissions || ARRAY['reports.read','reports.manage','monitoring.read']
  WHERE is_system AND name = 'owner' AND NOT ('reports.read' = ANY(permissions));
UPDATE roles SET permissions = permissions || ARRAY['reports.read','reports.manage']
  WHERE is_system AND name = 'manager' AND NOT ('reports.read' = ANY(permissions));
