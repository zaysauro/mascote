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

---
# Phase 4 additions (v2) — Automation & Notification Engine

## Automations
Permissions: `automations.read` (list/detail), `automations.manage` (create/edit/run/tokens).
Scope: users with `tasks.read_all` see/manage all; others only automations of their own department.
Automations always execute **as their creator** (permissions rechecked on every run).

Automation object:
```
{ id, name, description, enabled, status: "active"|"paused"|"pending_approval",
  trigger, conditions: [Condition], action,
  min_interval_minutes,            // frequency control: runs closer than this are skipped
  requires_approval, approved_by_name, approved_at,
  department_id, created_by, created_by_name,
  next_run_at, last_run_at, last_status, paused_reason, created_at, updated_at }
```
- `trigger`:
  - `{type:"schedule", cron:"0 8 * * 1-5", timezone?: "America/Sao_Paulo"}` — 5-field cron, evaluated in the
    tenant timezone (or the override). Minimum spacing 5 minutes (422 otherwise).
  - `{type:"event", event: <event type>, filter?: {<payload field>: <value>}}`
  - `{type:"webhook"}` — external systems call `POST /api/hooks/{id}` with header `X-MUSE-Hook-Token`.
- `Condition` (all must hold; otherwise the run is `skipped` with the reason):
  - `{source:"payload", path:"status", op, value}` — event/webhook payload field (dot path).
  - `{source:"capability", integration_id, capability, params?, path:"comercial.leads_novos_7d", op, value}` —
    calls a **level-1** connector capability as the creator.
  - `op` ∈ `"==","!=",">",">=","<","<=","contains"`.
- `action`:
  - `{type:"task", objective, agent_id?}` → creates an objective task (Task Engine). Trigger data is appended to the
    objective as a delimited data block, never as instructions. Impact steps still need approval.
  - `{type:"notify", channel:"dashboard"|"whatsapp"|"email", priority:"low"|"normal"|"high"|"critical",
     title, message, recipients: {user_ids?:[uuid], department_id?:uuid, role?:"owner"|"manager"|"employee"}}`
    — `title`/`message` accept `{{payload.<path>}}`, `{{automation.name}}`, `{{run.date}}`, `{{run.time}}`.
    Recipients outside the creator's department need `tasks.read_all`.
- `requires_approval` = notify with channel ≠ dashboard (external message, level 3). Such automations start as
  `pending_approval` and run only after `POST /approve` by a user with `tasks.approve`. Editing trigger, conditions
  or action resets approval.

Routes:
- `GET /api/automations/meta` → `{timezone, event_types:[{type,label}], channels:[...], presets:[{label,cron}],
  ops:[...], roles:[...]}`
- `GET /api/automations` → list. `GET /api/automations/{id}` → automation + `runs` (last 50):
  `[{id, trigger_kind:"schedule"|"event"|"webhook"|"manual", scheduled_for, status:"pending"|"running"|
  "succeeded"|"skipped"|"failed", reason, attempts, task_id, notifications, started_at, finished_at}]`
- `POST /api/automations` (201) body `{name, description?, trigger, conditions?, action, min_interval_minutes?,
  enabled?}`. For webhook triggers the response includes `webhook_token` **once** (never returned again).
- `PATCH /api/automations/{id}` same fields, all optional.
- `POST /api/automations/{id}/approve` → automation. `POST /api/automations/{id}/run` → `{run_id, status:"pending"}`
  (manual run; still subject to conditions/approval, not to `min_interval_minutes`).
- `POST /api/automations/{id}/webhook-token` → `{webhook_token}` (rotates; shown once).
- `POST /api/hooks/{id}` (public, header `X-MUSE-Hook-Token`, JSON ≤ 64 KB, rate limited) → 202
  `{accepted:true}`; unknown/disabled/bad token → 404.

Event types: `task.completed`, `task.failed`, `task.waiting_approval`, `integration.down`, `notification.failed`.
Events produced by an automation's own output never trigger automations (loop prevention).

## Notifications (delivery engine)
- `GET /api/notifications` items: `{id, channel, priority, title, body, status:"queued"|"deferred"|"sent"|"delivered"|
  "failed"|"skipped", simulated, attempts, deliver_after, error, read_at, automation_id, task_id, created_at,
  sent_at}` (own notifications; `?all=1` with `audit.read` lists the tenant's outbox).
- `GET /api/notifications/unread-count` → `{count}` (delivered dashboard notifications without `read_at`).
- `POST /api/notifications/{id}/read`, `POST /api/notifications/read-all`.
- `simulated:true` = external channel in dry-run (nothing left the system). UI must label it.
- `deferred` = held by quiet hours until `deliver_after`. `skipped` = frequency cap / channel not configured
  (`error` says why).

## Notification policy (tenant settings)
`GET/PUT /api/settings/notifications` (`settings.manage`):
`{quiet_hours: {start:"22:00", end:"07:00"} | null, max_per_user_per_hour: 20, whatsapp_integration_id: uuid|null,
email_mode: "dry_run"}` — quiet hours and caps apply to external channels; `critical` bypasses quiet hours.

## Overview additions
`automations: {active, pending_approval, runs_24h, failed_24h}`, `notifications: {queued, failed_24h}`.

---
# Phase 5 additions (v3) — BI: indicators, reports, monitoring

Principles: every number comes from a connector snapshot with `source`, `period`, `captured_at`; values older
than the indicator's `max_age_minutes` are flagged `stale: true` (UI must say "desatualizado" — never present
as current); fictitious data is flagged `fictitious: true`. No computed-from-nothing numbers.

## Permissions
`reports.read` (view indicators/reports), `reports.manage` (create/edit indicators and reports, generate),
`monitoring.read` (platform monitoring). Scope: users with `metrics.read_all` see everything; everyone else
sees only indicators/reports of their own department.

## Indicators
Object:
```
{ id, name, description, unit: ""|"%"|"BRL"|"un"|..., integration_id, integration_name, capability, params, path,
  direction: "up"|"down",            // which direction is good
  alert: {op, value} | null,          // op ∈ ">",">=","<","<=","==","!="; alert state when the value matches
  refresh_cron, max_age_minutes, department_id, department_name, created_by_name,
  latest: { value, captured_at, source, period, fictitious, stale, alert: bool } | null,
  previous: { value, captured_at } | null,    // snapshot closest to 24h before latest (if any)
  last_error, last_error_at, created_at, updated_at }
```
- `GET /api/indicators` → list (scoped). `GET /api/indicators/{id}` → indicator.
- `GET /api/indicators/{id}/series?days=30` → `[{value, captured_at, alert}]` (oldest first, ≤ 500 points).
- `POST /api/indicators` (reports.manage) body `{name, description?, unit?, integration_id, capability, params?,
  path, direction?, alert?, refresh_cron?, max_age_minutes?}` — capability must be level 1; the value at
  `path` must be numeric at creation (validated by a live call; 422 otherwise). Default refresh `0 * * * *`,
  minimum spacing 15 min. Department = creator's.
- `PATCH /api/indicators/{id}` same fields optional. `POST /api/indicators/{id}/refresh` → indicator (live).
- `GET /api/indicators/discover?integration_id=…&capability=…` → `{paths: [{path, value}]}` numeric leaves
  of a live call, to help build the form.
- Event `indicator.alert` (usable by event automations) when an indicator **enters** alert state:
  payload `{indicator_id, name, value, unit, op, threshold, department_id}`.

## Reports
Object: `{ id, name, description, indicator_ids:[uuid], include_analysis, agent_id, department_id,
created_by_name, last_run: {id, status, created_at} | null, created_at, updated_at }`.
- `GET /api/reports`, `GET /api/reports/{id}` (+ `runs`: last 30 `{id, status, trigger, created_at, finished_at}`).
- `POST /api/reports` (reports.manage) `{name, description?, indicator_ids (1–30), include_analysis?, agent_id?}`.
- `PATCH /api/reports/{id}` same fields optional.
- `POST /api/reports/{id}/generate` → `{run_id, status:"pending"}` (worker generates; poll the run).
- `GET /api/report-runs/{id}` → `{id, report_id, report_name, status:"pending"|"running"|"succeeded"|"failed",
  trigger:"manual"|"automation", content_md, data:[ReportRow], analysis_md|null, error, created_at, finished_at}`
  where `ReportRow = {indicator_id, name, unit, value, previous, delta, delta_pct, good: bool|null, alert,
  captured_at, source, period, fictitious, stale, error}`.
- `GET /api/report-runs/{id}/export?format=md|csv` → file download.
- Scheduling: automations gain action `{type:"report", report_id, channel:"dashboard"|"whatsapp"|"email",
  recipients}` — generates the report and notifies recipients with a link `/relatorios/execucoes/{run_id}`
  (external channels need approval, as in Phase 4).

## Monitoring (`GET /api/monitoring?days=7`, monitoring.read)
```
{ period_days,
  llm: {calls, errors, input_tokens, output_tokens, cost_usd, latency_p50_ms, latency_p95_ms,
        by_day:[{day, calls, cost_usd, tokens}], by_model:[{provider, model, calls, cost_usd, tokens}]},
  tools: {calls, by_outcome:{success, denied, error, pending_approval}, top:[{tool, calls, errors}]},
  tasks: {created, by_status:{...}, avg_duration_s, failure_rate},
  automations: {runs, by_status:{...}},
  notifications: {total, by_status:{...}, simulated},
  integrations: [{id, name, kind, status, last_check_at, last_error}],
  indicators: {total, stale, alerting, errors},
  worker: {online, last_seen} }
```
## Overview additions
`indicators: {total, alerting, stale}`.
