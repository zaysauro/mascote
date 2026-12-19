-- Mascote 003: least-privilege grants for the runtime role `mascote_app`.
-- No DELETE anywhere except role assignments; audit/metering tables are append-only.

GRANT USAGE ON SCHEMA public TO mascote_app;
GRANT EXECUTE ON FUNCTION mascote_current_tenant() TO mascote_app;
GRANT EXECUTE ON FUNCTION mascote_resolve_tenant(text) TO mascote_app;

GRANT SELECT, UPDATE ON tenants TO mascote_app;
GRANT SELECT, INSERT, UPDATE ON departments, users, roles, sessions, agents, conversations,
  messages, tasks, documents, integrations TO mascote_app;
GRANT SELECT, INSERT, DELETE ON user_roles TO mascote_app;
GRANT SELECT, INSERT ON audit_log, task_events, llm_calls, tool_calls TO mascote_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO mascote_app;

-- Column-level guard: the app may not rewrite who a row belongs to.
REVOKE UPDATE ON tenants FROM mascote_app;
GRANT UPDATE (name, branding, locale, timezone, ai_config) ON tenants TO mascote_app;
