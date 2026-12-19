-- Mascote 004: channel-independent notification outbox (Phase 4 builds delivery workers on it).
CREATE TABLE notifications (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  recipient_user_id  uuid REFERENCES users(id),
  channel            text NOT NULL CHECK (channel IN ('dashboard','whatsapp','email','webhook')),
  priority           text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  title              text NOT NULL,
  body               text NOT NULL,
  status             text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed','skipped')),
  dedup_key          text,
  task_id            uuid REFERENCES tasks(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  sent_at            timestamptz,
  error              text,
  UNIQUE (tenant_id, dedup_key)
);
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications USING (tenant_id = mascote_current_tenant())
  WITH CHECK (tenant_id = mascote_current_tenant());
GRANT SELECT, INSERT, UPDATE ON notifications TO mascote_app;
