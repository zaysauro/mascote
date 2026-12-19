# MUSE — API Contract (v0, Phase 1–2)

Base: backend FastAPI on `http://localhost:8000`, all routes under `/api`.
The web app proxies `/api/*` to the backend (Next.js rewrites), so the browser
is same-origin and auth uses an **httpOnly cookie** `muse_session`
(also accepted as `Authorization: Bearer <token>` for API clients/tests).

Errors: `{"detail": "<message>"}` with 400/401/403/404/409/422/429.
Timestamps: ISO-8601 UTC. IDs: UUID strings.

## Public
- `GET /api/health` → `{status, db, version}`
- `GET /api/public/branding/{tenant_slug}` → `Branding` (for the login screen)

## Auth
- `POST /api/auth/login` `{tenant_slug, email, password}` → `{user: Me, tenant: TenantInfo}` + sets cookie
- `POST /api/auth/logout` → `{ok: true}` (revokes the session)
- `GET /api/me` → `{user: Me, tenant: TenantInfo}`

```
Me = {id, name, email, department_id|null, roles: string[], permissions: string[]}
TenantInfo = {id, slug, name, branding: Branding, locale, timezone}
Branding = {assistant_name, company_name, logo_url|null, primary_color, accent_color, theme: "dark"|"light"}
```

Permissions are strings such as `users.read`, `users.manage`, `departments.manage`,
`audit.read`, `settings.manage`, `agents.read`, `agents.manage`, `tasks.read`,
`tasks.approve`, `memory.read`, `memory.write`, `assistant.use`,
`integrations.read`, `integrations.manage`. The UI hides modules the user cannot use;
the backend enforces them regardless.

## Overview  (`GET /api/overview`) — only real data
```
{generated_at,
 counts: {users, departments, agents, documents, conversations},
 tasks_by_status: {pending, planning, running, waiting_approval, completed, failed, cancelled},
 audit_events_24h, llm: {calls_24h, tokens_24h, cost_usd_24h, avg_latency_ms_24h},
 integrations: [{id, name, kind, status, last_check_at|null}]}
```

## Users / departments / roles
- `GET /api/users` → `[{id, name, email, department_id, roles, is_active, created_at}]`
- `POST /api/users` `{name, email, password, department_id?, roles: string[]}` (perm `users.manage`)
- `GET /api/departments` → `[{id, name, description, manager_user_id|null}]`
- `POST /api/departments` `{name, description?}` (perm `departments.manage`)
- `GET /api/roles` → `[{id, name, description, permissions: string[]}]`

## Agents
- `GET /api/agents` → `[{id, name, kind: "executive"|"manager"|"specialist", department_id|null, autonomy_level: 1..4, tools: string[], provider, model, is_active}]`

## Assistant
- `POST /api/assistant/chat` `{message, conversation_id?, agent_id?}` →
```
{conversation_id, message_id, reply,
 tool_calls: [{tool, input, ok, summary, source, fetched_at}],
 provider, model, usage: {input_tokens, output_tokens, cost_usd}, latency_ms,
 pending_approvals: [{task_id, title, level}]}
```
- `GET /api/assistant/conversations` → `[{id, title, agent_id, updated_at}]`
- `GET /api/assistant/conversations/{id}/messages` → `[{id, role: "user"|"assistant", content, tool_calls?, created_at}]`

## Tasks
- `GET /api/tasks?status=` → `[{id, title, status, autonomy_level, requested_by, assigned_agent_id, department_id, created_at, updated_at, result|null, error|null}]`
- `POST /api/tasks/{id}/approve` (perm `tasks.approve`) / `POST /api/tasks/{id}/cancel`

## Memory
- `GET /api/memory/documents` → `[{id, title, department_id|null, visibility, source, version, updated_at}]`
- `POST /api/memory/documents` `{title, content, department_id?, visibility: "tenant"|"department"|"restricted", source?}`
- `GET /api/memory/search?q=` → `[{document_id, title, snippet, score, source, version}]`

## Integrations
- `GET /api/integrations` → `[{id, name, kind, status, enabled, last_check_at, last_error}]`
- `POST /api/integrations/{id}/health` → same item, refreshed

## Audit
- `GET /api/audit?limit=100` → `[{id, at, actor_user_id, actor_name, actor_type: "user"|"agent"|"system", action, resource, outcome, details}]`

## Settings (white label)
- `GET /api/settings/branding` → `Branding & {locale, timezone}`
- `PUT /api/settings/branding` (perm `settings.manage`) same shape

---
# Phase 3 additions (v1)

## Tasks (async Task Engine)
Tasks now run in a background **worker**. `kind`: `"action"` (one stored tool call, created when an
agent needs approval) or `"objective"` (a goal the agent plans and executes step by step).
- Task list items gain: `kind, objective|null, attempts, max_attempts, run_after|null, current_step`.
- `POST /api/tasks` `{title, objective, agent_id?}` (perm `tasks.create`) → task (status `pending`).
- `GET /api/tasks/{id}` → task + `steps` + `events`:
```
steps:  [{no, tool, input, status: "success"|"error"|"denied"|"waiting_approval"|"approved", summary, source|null, at}]
events: [{at, from_status|null, to_status, actor, note}]
```
- `POST /api/tasks/{id}/approve` → now returns `{id, status: "pending"}` (queued; the worker executes it).
  The UI should poll `GET /api/tasks/{id}` every ~2 s while status is pending/planning/running.
- `POST /api/tasks/{id}/retry` (failed → pending; requester or `tasks.approve`).
- `GET /api/overview` gains `worker: {online: bool, last_seen|null, queue_pending, queue_running}`.

## Integrations management
- `GET /api/integrations/types` → `[{kind, label, secret_required, secret_label,
   config_fields: [{name, label, type: "string"|"url"|"boolean"|"integer"|"json"|"string_list", required, help}]}]`
- `GET /api/integrations` items gain `has_secret: bool, secret_set_at|null, config` (never the secret).
- `GET /api/integrations/{id}` → item + `capabilities: [{name, level, description, enabled}]`.
- `POST /api/integrations` `{kind, name, config}` (perm `integrations.manage`) → item (status `unconfigured`).
- `PATCH /api/integrations/{id}` `{name?, config?, enabled?}` (perm `integrations.manage`).
- `PUT /api/integrations/{id}/credentials` `{secret: string}` (perm `integrations.manage`) →
  `{has_secret: true, secret_set_at}`. Write-only: secrets are never returned.
- `POST /api/integrations/{id}/sync-tools` (MCP only, `integrations.manage`) → capabilities.
- `PATCH /api/integrations/{id}/tools/{tool_name}` `{enabled?, level? (1..4)}` (MCP only) → capability.
- `POST /api/integrations/{id}/health` now requires `integrations.manage`.

Levels shown in the UI: 1 Leitura · 2 Interno · 3 Impacto (aprovação) · 4 Crítico (aprovação de outra pessoa).
