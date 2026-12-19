-- MUSE 003: least-privilege grants for the runtime role `muse_app`.
-- No DELETE anywhere except role assignments; audit/metering tables are append-only.

GRANT USAGE ON SCHEMA public TO muse_app;
GRANT EXECUTE ON FUNCTION muse_current_tenant() TO muse_app;
GRANT EXECUTE ON FUNCTION muse_resolve_tenant(text) TO muse_app;

GRANT SELECT, UPDATE ON tenants TO muse_app;
GRANT SELECT, INSERT, UPDATE ON departments, users, roles, sessions, agents, conversations,
  messages, tasks, documents, integrations TO muse_app;
GRANT SELECT, INSERT, DELETE ON user_roles TO muse_app;
GRANT SELECT, INSERT ON audit_log, task_events, llm_calls, tool_calls TO muse_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO muse_app;

-- Column-level guard: the app may not rewrite who a row belongs to.
REVOKE UPDATE ON tenants FROM muse_app;
GRANT UPDATE (name, branding, locale, timezone, ai_config) ON tenants TO muse_app;
