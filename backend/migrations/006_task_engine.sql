-- Mascote 006: asynchronous Task Engine (worker, steps, resume) + credential metadata.

ALTER TABLE tasks
  ADD COLUMN kind          text NOT NULL DEFAULT 'action' CHECK (kind IN ('action','objective')),
  ADD COLUMN objective     text,
  ADD COLUMN attempts      int  NOT NULL DEFAULT 0,
  ADD COLUMN max_attempts  int  NOT NULL DEFAULT 3,
  ADD COLUMN run_after     timestamptz,
  ADD COLUMN locked_by     text,
  ADD COLUMN locked_at     timestamptz,
  ADD COLUMN current_step  int  NOT NULL DEFAULT 0,
  ADD COLUMN state         jsonb;          -- resumable agent-loop state for objective tasks
CREATE INDEX tasks_queue_idx ON tasks (status, run_after) WHERE status = 'pending';

CREATE TABLE task_steps (
  id         bigserial PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  task_id    uuid NOT NULL,
  no         int  NOT NULL,
  tool       text NOT NULL,
  input      jsonb NOT NULL DEFAULT '{}'::jsonb,
  status     text NOT NULL CHECK (status IN ('success','error','denied','waiting_approval','approved')),
  summary    text NOT NULL DEFAULT '',
  source     text,
  at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id)
);
CREATE INDEX task_steps_task_idx ON task_steps (task_id, no);
ALTER TABLE task_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON task_steps USING (tenant_id = mascote_current_tenant())
  WITH CHECK (tenant_id = mascote_current_tenant());
GRANT SELECT, INSERT, UPDATE ON task_steps TO mascote_app;

ALTER TABLE integrations ADD COLUMN secret_set_at timestamptz;

-- Worker registry: infrastructure only, holds no tenant data (no RLS needed).
CREATE TABLE workers (
  id          text PRIMARY KEY,
  hostname    text NOT NULL DEFAULT '',
  started_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON workers TO mascote_app;

-- Cross-tenant queue operations. SECURITY DEFINER is required because the worker has no tenant
-- context yet; the functions return only (tenant_id, task_id) and touch only queue columns.
CREATE OR REPLACE FUNCTION mascote_claim_tasks(p_worker text, p_limit int)
RETURNS TABLE (tenant_id uuid, task_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE tasks t SET locked_by = p_worker, locked_at = now(), attempts = t.attempts + 1
  WHERE t.id IN (
    SELECT q.id FROM tasks q JOIN tenants tn ON tn.id = q.tenant_id AND tn.is_active
    WHERE q.status = 'pending' AND q.locked_by IS NULL AND (q.run_after IS NULL OR q.run_after <= now())
    ORDER BY q.created_at
    LIMIT least(greatest(p_limit, 1), 50)
    FOR UPDATE OF q SKIP LOCKED)
  RETURNING t.tenant_id, t.id
$$;

CREATE OR REPLACE FUNCTION mascote_release_task(p_task uuid, p_worker text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE tasks SET locked_by = NULL, locked_at = NULL WHERE id = p_task AND locked_by = p_worker
$$;

CREATE OR REPLACE FUNCTION mascote_heartbeat_task(p_task uuid, p_worker text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE tasks SET locked_at = now() WHERE id = p_task AND locked_by = p_worker
$$;

-- Requeue tasks whose worker died (lock older than timeout). Over max_attempts => failed.
CREATE OR REPLACE FUNCTION mascote_reap_stale_tasks(p_timeout_seconds int)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT id, tenant_id, status, attempts, max_attempts FROM tasks
           WHERE locked_by IS NOT NULL AND locked_at < now() - make_interval(secs => p_timeout_seconds)
           FOR UPDATE SKIP LOCKED LOOP
    IF r.status IN ('planning','running','pending') THEN
      IF r.attempts >= r.max_attempts THEN
        UPDATE tasks SET status='failed', error='execução interrompida repetidamente', locked_by=NULL,
                         locked_at=NULL, updated_at=now() WHERE id = r.id;
        INSERT INTO task_events (tenant_id, task_id, from_status, to_status, actor, note)
        VALUES (r.tenant_id, r.id, r.status, 'failed', 'system:reaper', 'max attempts reached');
      ELSE
        UPDATE tasks SET status='pending', locked_by=NULL, locked_at=NULL, run_after=now() + interval '5 seconds',
                         updated_at=now() WHERE id = r.id;
        INSERT INTO task_events (tenant_id, task_id, from_status, to_status, actor, note)
        VALUES (r.tenant_id, r.id, r.status, 'pending', 'system:reaper', 'resumed after worker interruption');
      END IF;
    ELSE
      UPDATE tasks SET locked_by=NULL, locked_at=NULL WHERE id = r.id;
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION mascote_claim_tasks(text,int), mascote_release_task(uuid,text),
  mascote_heartbeat_task(uuid,text), mascote_reap_stale_tasks(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_claim_tasks(text,int), mascote_release_task(uuid,text),
  mascote_heartbeat_task(uuid,text), mascote_reap_stale_tasks(int) TO mascote_app;

-- Permission for agents to query tenant integrations (connector tools).
UPDATE roles SET permissions = array_append(permissions, 'integrations.query')
  WHERE is_system AND name IN ('owner','manager') AND NOT ('integrations.query' = ANY(permissions));
UPDATE agents SET tools = array_append(tools, 'connector:*')
  WHERE kind IN ('executive','manager') AND NOT ('connector:*' = ANY(tools));
