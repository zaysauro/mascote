-- Mascote 009: Automation Engine (schedules, events, webhooks) + notification delivery engine.

-- ---------- automations ----------
CREATE TABLE automations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  name                 text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  description          text NOT NULL DEFAULT '',
  enabled              boolean NOT NULL DEFAULT true,
  trigger              jsonb NOT NULL,
  conditions           jsonb NOT NULL DEFAULT '[]'::jsonb,
  action               jsonb NOT NULL,
  min_interval_minutes int NOT NULL DEFAULT 0 CHECK (min_interval_minutes BETWEEN 0 AND 10080),
  requires_approval    boolean NOT NULL DEFAULT false,
  approved_by          uuid,
  approved_at          timestamptz,
  webhook_token_hash   text,                       -- sha256 of the token; the token itself is never stored
  department_id        uuid,
  created_by           uuid NOT NULL,
  next_run_at          timestamptz,
  last_run_at          timestamptz,
  last_status          text,
  paused_reason        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id, id)
);
CREATE INDEX automations_due_idx ON automations (next_run_at) WHERE enabled AND next_run_at IS NOT NULL;

CREATE TABLE automation_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  automation_id  uuid NOT NULL,
  trigger_kind   text NOT NULL CHECK (trigger_kind IN ('schedule','event','webhook','manual')),
  scheduled_for  timestamptz NOT NULL DEFAULT now(),
  event_id       bigint,
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','running','succeeded','skipped','failed')),
  reason         text,
  attempts       int NOT NULL DEFAULT 0,
  run_after      timestamptz,
  locked_by      text,
  locked_at      timestamptz,
  task_id        uuid,
  notifications  int NOT NULL DEFAULT 0,
  started_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, automation_id) REFERENCES automations(tenant_id, id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, id)
);
-- Idempotency: one run per schedule slot and one per event, whatever happens to the scheduler.
CREATE UNIQUE INDEX automation_runs_slot_uq ON automation_runs (automation_id, scheduled_for)
  WHERE trigger_kind = 'schedule';
CREATE UNIQUE INDEX automation_runs_event_uq ON automation_runs (automation_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX automation_runs_queue_idx ON automation_runs (tenant_id, status, run_after);
CREATE INDEX automation_runs_auto_idx ON automation_runs (automation_id, created_at DESC);

-- ---------- events (outbox written by triggers; consumed by the automation scheduler) ----------
CREATE TABLE events (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  type          text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  automated     boolean NOT NULL DEFAULT false,   -- produced by an automation's own output: never re-triggers
  created_at    timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz
);
CREATE INDEX events_pending_idx ON events (tenant_id, id) WHERE processed_at IS NULL;

-- ---------- links + delivery columns ----------
ALTER TABLE tasks ADD COLUMN automation_id uuid;
ALTER TABLE tasks ADD CONSTRAINT tasks_automation_fk FOREIGN KEY (tenant_id, automation_id)
  REFERENCES automations(tenant_id, id);

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_status_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
  CHECK (status IN ('queued','deferred','sent','delivered','failed','skipped'));
ALTER TABLE notifications
  ADD COLUMN automation_id uuid,
  ADD COLUMN simulated     boolean NOT NULL DEFAULT false,
  ADD COLUMN attempts      int NOT NULL DEFAULT 0,
  ADD COLUMN deliver_after timestamptz,
  ADD COLUMN read_at       timestamptz,
  ADD COLUMN locked_by     text,
  ADD COLUMN locked_at     timestamptz;
ALTER TABLE notifications ADD CONSTRAINT notifications_automation_fk FOREIGN KEY (tenant_id, automation_id)
  REFERENCES automations(tenant_id, id);
CREATE INDEX notifications_queue_idx ON notifications (tenant_id, status, deliver_after)
  WHERE status IN ('queued','deferred');
CREATE INDEX notifications_recipient_idx ON notifications (tenant_id, recipient_user_id, created_at DESC);

ALTER TABLE tenants ADD COLUMN notification_policy jsonb NOT NULL DEFAULT
  '{"quiet_hours": null, "max_per_user_per_hour": 20, "whatsapp_integration_id": null, "email_mode": "dry_run"}';

-- ---------- RLS + grants ----------
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['automations','automation_runs','events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = mascote_current_tenant()) '
                   'WITH CHECK (tenant_id = mascote_current_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON automations, automation_runs, events TO mascote_app;
GRANT USAGE ON SEQUENCE events_id_seq TO mascote_app;

-- ---------- event emission (DB triggers: covers API, worker and reaper paths alike) ----------
CREATE OR REPLACE FUNCTION mascote_emit_task_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('completed','failed','waiting_approval') THEN
    INSERT INTO events (tenant_id, type, payload, automated)
    VALUES (NEW.tenant_id, 'task.' || NEW.status,
            jsonb_build_object('task_id', NEW.id, 'title', NEW.title, 'kind', NEW.kind,
                               'level', NEW.autonomy_level, 'error', left(coalesce(NEW.error, ''), 300),
                               'department_id', NEW.department_id),
            NEW.automation_id IS NOT NULL);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_emit_event AFTER UPDATE OF status ON tasks
  FOR EACH ROW EXECUTE FUNCTION mascote_emit_task_event();

CREATE OR REPLACE FUNCTION mascote_emit_integration_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'down' AND OLD.status IS DISTINCT FROM 'down' THEN
    INSERT INTO events (tenant_id, type, payload)
    VALUES (NEW.tenant_id, 'integration.down',
            jsonb_build_object('integration_id', NEW.id, 'name', NEW.name, 'kind', NEW.kind,
                               'error', left(coalesce(NEW.last_error, ''), 300)));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER integrations_emit_event AFTER UPDATE OF status ON integrations
  FOR EACH ROW EXECUTE FUNCTION mascote_emit_integration_event();

CREATE OR REPLACE FUNCTION mascote_emit_notification_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'failed' AND OLD.status IS DISTINCT FROM 'failed' THEN
    INSERT INTO events (tenant_id, type, payload, automated)
    VALUES (NEW.tenant_id, 'notification.failed',
            jsonb_build_object('notification_id', NEW.id, 'channel', NEW.channel, 'title', NEW.title,
                               'error', left(coalesce(NEW.error, ''), 300)),
            NEW.automation_id IS NOT NULL);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notifications_emit_event AFTER UPDATE OF status ON notifications
  FOR EACH ROW EXECUTE FUNCTION mascote_emit_notification_event();

-- ---------- cross-tenant work discovery ----------
-- SECURITY DEFINER, but they only reveal WHICH active tenants have due work; all reading and
-- processing then happens inside the tenant's own RLS context.
CREATE OR REPLACE FUNCTION mascote_tenants_with_work(p_kind text)
RETURNS TABLE (tenant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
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
    ELSE false END
  LIMIT 200
$$;
REVOKE EXECUTE ON FUNCTION mascote_tenants_with_work(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_tenants_with_work(text) TO mascote_app;

-- ---------- permissions ----------
UPDATE roles SET permissions = array_append(permissions, 'automations.read')
  WHERE is_system AND name IN ('owner','manager') AND NOT ('automations.read' = ANY(permissions));
UPDATE roles SET permissions = array_append(permissions, 'automations.manage')
  WHERE is_system AND name IN ('owner','manager') AND NOT ('automations.manage' = ANY(permissions));

-- Public webhook entry: resolves the tenant of an enabled webhook automation (no other data).
-- Token verification happens afterwards inside the tenant's RLS context.
CREATE OR REPLACE FUNCTION mascote_resolve_hook(p_automation uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.tenant_id FROM automations a JOIN tenants t ON t.id = a.tenant_id AND t.is_active
  WHERE a.id = p_automation AND a.enabled AND a.trigger->>'type' = 'webhook' AND a.webhook_token_hash IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION mascote_resolve_hook(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_resolve_hook(uuid) TO mascote_app;

-- The app may update the notification policy (column-level grant, like branding).
GRANT UPDATE (notification_policy) ON tenants TO mascote_app;
