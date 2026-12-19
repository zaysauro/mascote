-- Mascote 010: fair cross-tenant work discovery (random order, so >200 busy tenants cannot starve some).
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
    ELSE false END
  ORDER BY random()
  LIMIT 200
$$;
REVOKE EXECUTE ON FUNCTION mascote_tenants_with_work(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mascote_tenants_with_work(text) TO mascote_app;
