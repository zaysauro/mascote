-- Mascote 008: hardening from security review #2.
-- 1) 'manual' tasks (human to-dos created by agents) are never claimed by the worker.
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_kind_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_kind_check CHECK (kind IN ('action','objective','manual'));
UPDATE tasks SET kind = 'manual' WHERE kind = 'action' AND action IS NULL;

CREATE OR REPLACE FUNCTION mascote_claim_tasks(p_worker text, p_limit int)
RETURNS TABLE (tenant_id uuid, task_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE tasks t SET locked_by = p_worker, locked_at = now(), attempts = t.attempts + 1
  WHERE t.id IN (
    SELECT q.id FROM tasks q JOIN tenants tn ON tn.id = q.tenant_id AND tn.is_active
    WHERE q.status = 'pending' AND q.kind IN ('action','objective') AND q.locked_by IS NULL
      AND (q.run_after IS NULL OR q.run_after <= now())
    ORDER BY q.created_at
    LIMIT least(greatest(p_limit, 1), 50)
    FOR UPDATE OF q SKIP LOCKED)
  RETURNING t.tenant_id, t.id
$$;

-- 2) Reaper: minimum timeout (cannot steal live tasks), and an approved impact action that was
--    interrupted mid-execution is never replayed (its outcome is unknown) -> failed, approval cleared.
CREATE OR REPLACE FUNCTION mascote_reap_stale_tasks(p_timeout_seconds int)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT id, tenant_id, status, kind, autonomy_level, attempts, max_attempts FROM tasks
           WHERE locked_by IS NOT NULL
             AND locked_at < now() - make_interval(secs => greatest(p_timeout_seconds, 60))
           FOR UPDATE SKIP LOCKED LOOP
    IF r.status IN ('planning','running') AND r.kind = 'action' AND r.autonomy_level >= 3 THEN
      UPDATE tasks SET status='failed', approved_by=NULL, approved_at=NULL, locked_by=NULL, locked_at=NULL,
                       error='execução interrompida; resultado desconhecido — verifique antes de repetir',
                       updated_at=now() WHERE id = r.id;
      INSERT INTO task_events (tenant_id, task_id, from_status, to_status, actor, note)
      VALUES (r.tenant_id, r.id, r.status, 'failed', 'system:reaper', 'approved action interrupted; not replayed');
    ELSIF r.status IN ('planning','running','pending') THEN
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

REVOKE EXECUTE ON FUNCTION mascote_claim_tasks(text,int), mascote_reap_stale_tasks(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_claim_tasks(text,int), mascote_reap_stale_tasks(int) TO mascote_app;
