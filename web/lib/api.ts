// Typed client for the Mascote backend. Mirrors docs/API_CONTRACT.md (v0 + Phase 3 v1 + Phase 4 v2 + Phase 5 v3 + Phase 6 v4).
// All calls go to same-origin `/api/*` (proxied by next.config rewrites) so the
// httpOnly `mascote_session` cookie is sent automatically.

export type Theme = "dark" | "light";

export interface Branding {
  assistant_name: string;
  company_name: string;
  logo_url: string | null;
  primary_color: string;
  accent_color: string;
  theme: Theme;
}

export interface Me {
  id: string;
  name: string;
  email: string;
  department_id: string | null;
  roles: string[];
  permissions: string[];
}

export interface TenantInfo {
  id: string;
  slug: string;
  name: string;
  branding: Branding;
  locale: string;
  timezone: string;
}

export interface Session {
  user: Me;
  tenant: TenantInfo;
}

export type TaskStatus =
  | "pending"
  | "planning"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export interface OverviewIntegration {
  id: string;
  name: string;
  kind: string;
  status: string;
  last_check_at: string | null;
}

export interface Overview {
  generated_at: string;
  counts: { users: number; departments: number; agents: number; documents: number; conversations: number };
  tasks_by_status: Record<TaskStatus, number>;
  audit_events_24h: number;
  llm: { calls_24h: number; tokens_24h: number; cost_usd_24h: number; avg_latency_ms_24h: number };
  integrations: OverviewIntegration[];
  /** Phase 3: background worker heartbeat. Absent on older backends. */
  worker?: WorkerStatus;
  /** Phase 4: automation engine counters. Absent on older backends. */
  automations?: { active?: number; pending_approval?: number; runs_24h?: number; failed_24h?: number };
  /** Phase 4: notification delivery counters. Absent on older backends. */
  notifications?: { queued?: number; failed_24h?: number };
  /** Phase 5: BI indicator counters. Absent on older backends. */
  indicators?: { total?: number; alerting?: number; stale?: number };
}

export interface WorkerStatus {
  online: boolean;
  last_seen: string | null;
  queue_pending: number;
  queue_running: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  department_id: string | null;
  roles: string[];
  is_active: boolean;
  created_at: string;
  /** Phase 6. Absent on older backends (derive from is_active). */
  status?: UserStatus;
  job_title?: string | null;
}

export type UserStatus = "active" | "invited" | "inactive";

export interface UserCreate {
  name: string;
  email: string;
  /** Omit when `invite: true` (Phase 6). */
  password?: string;
  department_id?: string;
  roles: string[];
  job_title?: string;
  invite?: boolean;
}

/** POST /users response: a user, or (invite flow) `{id, invite_url, invite_expires_at}`. */
export type UserCreateResult = Partial<User> & { id: string; invite_url?: string; invite_expires_at?: string };

export interface UserUpdate {
  name?: string;
  job_title?: string | null;
  department_id?: string | null;
  roles?: string[];
  is_active?: boolean;
}

export interface InviteLink {
  invite_url: string;
  expires_at: string | null;
}

export interface Department {
  id: string;
  name: string;
  description: string | null;
  manager_user_id: string | null;
}

export interface Role {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  /** Phase 6 */
  is_system?: boolean;
  users?: number;
}

export interface Permission {
  key: string;
  label: string;
}

export interface RoleCreate {
  name: string;
  description: string;
  permissions: string[];
}

export interface Agent {
  id: string;
  name: string;
  kind: "executive" | "manager" | "specialist";
  department_id: string | null;
  autonomy_level: number;
  tools: string[];
  provider: string;
  model: string;
  is_active: boolean;
  /** Phase 6 */
  instructions?: string | null;
  department_name?: string | null;
  created_at?: string;
}

export type AgentKind = Agent["kind"];

export interface AgentMeta {
  kinds?: { value: string; label: string }[];
  tools?: { name: string; description: string | null; level: number }[];
  providers?: { name: string; label: string }[];
  max_autonomy?: number;
}

export interface AgentCreate {
  name: string;
  kind: AgentKind;
  department_id?: string | null;
  autonomy_level: number;
  tools: string[];
  instructions: string;
  provider?: string | null;
  model?: string | null;
}

export type AgentUpdate = Partial<AgentCreate> & { is_active?: boolean };

export type DomainStatus = "pending" | "verified" | "failed";

export interface CustomDomain {
  id: string;
  domain: string;
  status: DomainStatus | string;
  txt_name: string;
  txt_value: string;
  verified_at: string | null;
  last_check_at: string | null;
  last_error: string | null;
  created_at: string;
}

export type HostBranding = Branding & { tenant_slug: string };

export interface PublicInvite {
  company_name: string;
  assistant_name: string;
  primary_color: string;
  accent_color: string;
  logo_url: string | null;
  name: string;
  email: string;
  expires_at: string | null;
}

export interface OnboardingStep {
  key: string;
  label: string;
  description: string;
  done: boolean;
  href: string | null;
  optional: boolean;
}

export interface Onboarding {
  completed: number;
  total: number;
  steps: OnboardingStep[];
}

// ---------------------------------------------------------------- Phase 6 — platform console

export interface PlatformOperator {
  id: string;
  name: string;
  email: string;
}

export interface PlatformTenant {
  id: string;
  slug: string;
  name: string;
  is_active: boolean;
  suspended_reason: string | null;
  created_at: string;
  users_total: number;
  users_active_30d: number;
  last_activity_at: string | null;
  domains_verified: number;
  owner_pending: boolean;
}

export interface PlatformTenantCreate {
  name: string;
  slug: string;
  locale?: string;
  timezone?: string;
  branding?: { assistant_name: string; primary_color: string; accent_color: string; logo_url?: string };
  departments: string[];
  template: "padrao" | "vazio";
  owner: { name: string; email: string };
}

export interface PlatformTenantCreated {
  tenant: PlatformTenant;
  owner_invite_url: string;
  invite_expires_at: string | null;
}

export interface PlatformAuditEvent {
  id: string;
  at: string;
  operator_name: string | null;
  action: string;
  tenant_id: string | null;
  tenant_name: string | null;
  details: unknown;
}

export interface ToolCall {
  tool: string;
  input: unknown;
  ok: boolean;
  summary: string;
  source: string;
  fetched_at: string;
}

export interface PendingApproval {
  task_id: string;
  title: string;
  level: number;
}

export interface ChatResponse {
  conversation_id: string;
  message_id: string;
  reply: string;
  tool_calls: ToolCall[];
  provider: string;
  model: string;
  usage: { input_tokens: number; output_tokens: number; cost_usd: number };
  latency_ms: number;
  pending_approvals: PendingApproval[];
}

export interface Conversation {
  id: string;
  title: string;
  agent_id: string | null;
  updated_at: string;
}

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls?: ToolCall[] | null;
  created_at: string;
}

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  autonomy_level: number;
  requested_by: string | null;
  assigned_agent_id: string | null;
  department_id: string | null;
  created_at: string;
  updated_at: string;
  result: unknown | null;
  error: string | null;
  // Phase 3 (async Task Engine)
  kind?: TaskKind;
  objective?: string | null;
  attempts?: number;
  max_attempts?: number;
  run_after?: string | null;
  current_step?: number | null;
}

export type TaskKind = "action" | "objective";

export type TaskStepStatus = "success" | "error" | "denied" | "waiting_approval" | "approved";

export interface TaskStep {
  no: number;
  tool: string;
  input: unknown;
  status: TaskStepStatus;
  summary: string | null;
  source: string | null;
  at: string;
}

export interface TaskEvent {
  at: string;
  from_status: TaskStatus | null;
  to_status: TaskStatus;
  actor: string | null;
  note: string | null;
}

export interface TaskDetail extends Task {
  steps: TaskStep[];
  events: TaskEvent[];
}

export interface TaskCreate {
  title: string;
  objective: string;
  agent_id?: string;
}

export type Visibility = "tenant" | "department" | "restricted";

export interface MemoryDocument {
  id: string;
  title: string;
  department_id: string | null;
  visibility: Visibility;
  source: string | null;
  version: number;
  updated_at: string;
}

export interface MemoryDocumentCreate {
  title: string;
  content: string;
  department_id?: string;
  visibility: Visibility;
  source?: string;
}

export interface MemorySearchHit {
  document_id: string;
  title: string;
  snippet: string;
  score: number;
  source: string | null;
  version: number;
}

export interface Integration {
  id: string;
  name: string;
  kind: string;
  status: string;
  enabled: boolean;
  last_check_at: string | null;
  last_error: string | null;
  // Phase 3 (integrations management). The secret itself is never returned.
  has_secret?: boolean;
  secret_set_at?: string | null;
  config?: Record<string, unknown> | null;
}

export type ConfigFieldType = "string" | "url" | "boolean" | "integer" | "json" | "string_list";

export interface ConfigField {
  name: string;
  label: string;
  type: ConfigFieldType;
  required: boolean;
  help: string | null;
}

export interface IntegrationType {
  kind: string;
  label: string;
  secret_required: boolean;
  secret_label: string | null;
  config_fields: ConfigField[];
}

export interface Capability {
  name: string;
  /** 1 Leitura · 2 Interno · 3 Impacto · 4 Crítico */
  level: number;
  description: string | null;
  enabled: boolean;
}

export interface IntegrationDetail extends Integration {
  capabilities: Capability[];
}

export interface IntegrationCreate {
  kind: string;
  name: string;
  config: Record<string, unknown>;
}

export interface IntegrationUpdate {
  name?: string;
  config?: Record<string, unknown>;
  enabled?: boolean;
}

export interface AuditEvent {
  id: string;
  at: string;
  actor_user_id: string | null;
  actor_name: string | null;
  actor_type: "user" | "agent" | "system";
  action: string;
  resource: string;
  outcome: string;
  details: unknown;
}

export type BrandingSettings = Branding & { locale: string; timezone: string };

// ---------------------------------------------------------------- Phase 4 (v2)

export type AutomationStatus = "active" | "paused" | "pending_approval";

export type AutomationTrigger =
  | { type: "schedule"; cron: string; timezone?: string | null }
  | { type: "event"; event: string; filter?: Record<string, unknown> | null }
  | { type: "webhook" };

export type ConditionOp = "==" | "!=" | ">" | ">=" | "<" | "<=" | "contains";

export type AutomationCondition =
  | { source: "payload"; path: string; op: ConditionOp; value: unknown }
  | { source: "capability"; integration_id: string; capability: string; params?: Record<string, unknown> | null; path: string; op: ConditionOp; value: unknown };

export type NotifyChannel = "dashboard" | "whatsapp" | "email";
export type NotifyPriority = "low" | "normal" | "high" | "critical";

export interface NotifyRecipients {
  user_ids?: string[];
  department_id?: string;
  role?: string;
}

export type AutomationAction =
  | { type: "task"; objective: string; agent_id?: string | null }
  | { type: "notify"; channel: NotifyChannel; priority: NotifyPriority; title: string; message: string; recipients: NotifyRecipients }
  | { type: "report"; report_id: string; channel: NotifyChannel; recipients: NotifyRecipients };

export interface Automation {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  status: AutomationStatus;
  trigger: AutomationTrigger;
  conditions?: AutomationCondition[] | null;
  action: AutomationAction;
  min_interval_minutes?: number | null;
  requires_approval?: boolean;
  approved_by_name?: string | null;
  approved_at?: string | null;
  department_id?: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  next_run_at?: string | null;
  last_run_at?: string | null;
  last_status?: string | null;
  paused_reason?: string | null;
  created_at?: string;
  updated_at?: string;
  /** Only in the POST response for webhook triggers (shown once). */
  webhook_token?: string;
}

export type AutomationRunStatus = "pending" | "running" | "succeeded" | "skipped" | "failed";

export interface AutomationRun {
  id: string;
  trigger_kind: "schedule" | "event" | "webhook" | "manual" | string;
  scheduled_for: string | null;
  status: AutomationRunStatus;
  reason: string | null;
  attempts: number | null;
  task_id: string | null;
  /** Count of notifications produced (tolerates a list too). */
  notifications: number | unknown[] | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface AutomationDetail extends Automation {
  runs?: AutomationRun[];
}

export interface AutomationCreate {
  name: string;
  description?: string;
  trigger: AutomationTrigger;
  conditions?: AutomationCondition[];
  action: AutomationAction;
  min_interval_minutes?: number;
  enabled?: boolean;
}

export type AutomationUpdate = Partial<AutomationCreate>;

/** Meta entries may come as plain strings or as {value|type, label}. */
export type MetaOption = string | { value?: string; type?: string; label?: string };

export interface AutomationMeta {
  timezone?: string;
  event_types?: { type: string; label: string }[];
  channels?: MetaOption[];
  presets?: { label: string; cron: string }[];
  ops?: MetaOption[];
  roles?: MetaOption[];
}

export type NotificationStatus = "queued" | "deferred" | "sent" | "delivered" | "failed" | "skipped";

export interface AppNotification {
  id: string;
  channel: string;
  priority: string;
  title: string;
  body: string | null;
  status: NotificationStatus | string;
  simulated: boolean;
  attempts: number | null;
  deliver_after: string | null;
  error: string | null;
  read_at: string | null;
  automation_id: string | null;
  task_id: string | null;
  created_at: string;
  sent_at: string | null;
  /** Phase 5: internal app path (always starts with "/"), e.g. /relatorios/execucoes/<id>. */
  link?: string | null;
}

export interface NotificationPolicy {
  quiet_hours: { start: string; end: string } | null;
  max_per_user_per_hour: number;
  whatsapp_integration_id: string | null;
  email_mode: string;
}

// ---------------------------------------------------------------- Phase 5 (v3) — BI

export type AlertOp = ">" | ">=" | "<" | "<=" | "==" | "!=";

export interface IndicatorAlert {
  op: AlertOp;
  value: number;
}

export interface IndicatorSnapshot {
  value: number | null;
  captured_at: string | null;
  source: string | null;
  period: string | null;
  fictitious?: boolean;
  stale?: boolean;
  alert?: boolean;
}

export interface Indicator {
  id: string;
  name: string;
  description: string | null;
  unit: string | null;
  integration_id: string;
  integration_name?: string | null;
  capability: string;
  params?: Record<string, unknown> | null;
  path: string;
  direction?: "up" | "down" | null;
  alert?: IndicatorAlert | null;
  refresh_cron?: string | null;
  max_age_minutes?: number | null;
  department_id?: string | null;
  department_name?: string | null;
  created_by_name?: string | null;
  latest?: IndicatorSnapshot | null;
  previous?: { value: number | null; captured_at: string | null } | null;
  last_error?: string | null;
  last_error_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SeriesPoint {
  value: number;
  captured_at: string;
  alert?: boolean;
}

export interface IndicatorCreate {
  name: string;
  description?: string;
  unit?: string;
  integration_id: string;
  capability: string;
  params?: Record<string, unknown>;
  path: string;
  direction?: "up" | "down";
  alert?: IndicatorAlert | null;
  refresh_cron?: string;
  max_age_minutes?: number;
}

export type IndicatorUpdate = Partial<IndicatorCreate>;

export type ReportRunStatus = "pending" | "running" | "succeeded" | "failed";

export interface Report {
  id: string;
  name: string;
  description: string | null;
  indicator_ids: string[];
  include_analysis: boolean;
  agent_id: string | null;
  department_id?: string | null;
  created_by_name?: string | null;
  last_run?: { id: string; status: ReportRunStatus | string; created_at: string } | null;
  created_at?: string;
  updated_at?: string;
}

export interface ReportRunSummary {
  id: string;
  status: ReportRunStatus | string;
  trigger: "manual" | "automation" | string;
  created_at: string;
  finished_at: string | null;
}

export interface ReportDetail extends Report {
  runs?: ReportRunSummary[];
}

export interface ReportCreate {
  name: string;
  description?: string;
  indicator_ids: string[];
  include_analysis?: boolean;
  agent_id?: string | null;
}

export interface ReportRow {
  indicator_id: string;
  name: string;
  unit: string | null;
  value: number | null;
  previous: number | null;
  delta: number | null;
  delta_pct: number | null;
  good: boolean | null;
  alert: boolean | null;
  captured_at: string | null;
  source: string | null;
  period: string | null;
  fictitious: boolean | null;
  stale: boolean | null;
  error: string | null;
}

export interface ReportRun {
  id: string;
  report_id: string;
  report_name: string | null;
  status: ReportRunStatus | string;
  trigger: "manual" | "automation" | string;
  content_md: string | null;
  data: ReportRow[] | null;
  analysis_md: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface Monitoring {
  period_days?: number;
  llm?: {
    calls?: number;
    errors?: number;
    input_tokens?: number;
    output_tokens?: number;
    cost_usd?: number;
    latency_p50_ms?: number;
    latency_p95_ms?: number;
    by_day?: { day: string; calls?: number; cost_usd?: number; tokens?: number }[];
    by_model?: { provider: string; model: string; calls?: number; cost_usd?: number; tokens?: number }[];
  };
  tools?: {
    calls?: number;
    by_outcome?: { success?: number; denied?: number; error?: number; pending_approval?: number };
    top?: { tool: string; calls?: number; errors?: number }[];
  };
  tasks?: { created?: number; by_status?: Record<string, number>; avg_duration_s?: number | null; failure_rate?: number | null };
  automations?: { runs?: number; by_status?: Record<string, number> };
  notifications?: { total?: number; by_status?: Record<string, number>; simulated?: number };
  integrations?: { id: string; name: string; kind: string; status: string; last_check_at: string | null; last_error: string | null }[];
  indicators?: { total?: number; stale?: number; alerting?: number; errors?: number };
  worker?: { online: boolean; last_seen: string | null };
}

export class ApiError extends Error {
  status: number;
  /** The platform login answered "password ok, now the authenticator code" (header X-Mascote-MFA). */
  mfaRequired: boolean;
  constructor(status: number, message: string, mfaRequired = false) {
    super(message);
    this.status = status;
    this.mfaRequired = mfaRequired;
  }
}

export const UNAUTHORIZED_EVENT = "mascote:unauthorized";
/** Fired when a platform-console call returns 401 (separate from the tenant session). */
export const PLATFORM_UNAUTHORIZED_EVENT = "mascote:platform-unauthorized";

function detailToMessage(detail: unknown, status: number): string {
  if (typeof detail === "string") return detail;
  // FastAPI 422 validation errors: [{loc, msg, type}]
  if (Array.isArray(detail)) {
    return detail
      .map((d) => (d && typeof d === "object" && "msg" in d ? String((d as { msg: unknown }).msg) : String(d)))
      .join("; ");
  }
  if (status === 0) return "Não foi possível conectar ao servidor.";
  return `Erro ${status}`;
}

async function request<T>(method: string, path: string, body?: unknown, opts: { silent401?: boolean; unauthorizedEvent?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "include",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "Não foi possível conectar ao servidor.");
  }

  if (!res.ok) {
    let detail: unknown = undefined;
    try {
      detail = (await res.json())?.detail;
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 401 && !opts.silent401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event(opts.unauthorizedEvent ?? UNAUTHORIZED_EVENT));
    }
    const msg =
      detail !== undefined
        ? detailToMessage(detail, res.status)
        : res.status >= 500
          ? "Erro interno do servidor."
          : `Erro ${res.status}`;
    throw new ApiError(res.status, msg, res.headers.get("x-mascote-mfa") === "required");
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const enc = encodeURIComponent;

export const api = {
  health: () => request<{ status: string; db: string; version: string }>("GET", "/health"),
  publicBranding: (slug: string) => request<Branding>("GET", `/public/branding/${enc(slug)}`, undefined, { silent401: true }),

  login: (tenant_slug: string, email: string, password: string) =>
    request<Session>("POST", "/auth/login", { tenant_slug, email, password }, { silent401: true }),
  logout: () => request<{ ok: boolean }>("POST", "/auth/logout", undefined, { silent401: true }),
  me: () => request<Session>("GET", "/me", undefined, { silent401: true }),

  overview: () => request<Overview>("GET", "/overview"),

  users: () => request<User[]>("GET", "/users"),
  createUser: (data: UserCreate) => request<UserCreateResult>("POST", "/users", data),
  updateUser: (id: string, data: UserUpdate) => request<User>("PATCH", `/users/${enc(id)}`, data),
  userInvite: (id: string) => request<InviteLink>("POST", `/users/${enc(id)}/invite`),
  departments: () => request<Department[]>("GET", "/departments"),
  createDepartment: (data: { name: string; description?: string }) => request<Department>("POST", "/departments", data),
  roles: () => request<Role[]>("GET", "/roles"),
  permissions: () => request<Permission[]>("GET", "/permissions"),
  createRole: (data: RoleCreate) => request<Role>("POST", "/roles", data),
  updateRole: (id: string, data: { description?: string; permissions?: string[] }) => request<Role>("PATCH", `/roles/${enc(id)}`, data),

  agents: () => request<Agent[]>("GET", "/agents"),
  agentsMeta: () => request<AgentMeta>("GET", "/agents/meta"),
  createAgent: (data: AgentCreate) => request<Agent>("POST", "/agents", data),
  updateAgent: (id: string, data: AgentUpdate) => request<Agent>("PATCH", `/agents/${enc(id)}`, data),

  // Phase 6: custom domains
  domains: () => request<CustomDomain[]>("GET", "/settings/domains"),
  addDomain: (domain: string) => request<CustomDomain>("POST", "/settings/domains", { domain }),
  verifyDomain: (id: string) => request<CustomDomain>("POST", `/settings/domains/${enc(id)}/verify`),
  removeDomain: (id: string) => request<{ ok: boolean }>("POST", `/settings/domains/${enc(id)}/remove`),

  // Phase 6: onboarding
  onboarding: () => request<Onboarding>("GET", "/onboarding"),

  // Phase 6: public (no session)
  brandingByHost: (host: string) => request<HostBranding>("GET", `/public/branding?host=${enc(host)}`, undefined, { silent401: true }),
  // Invite tokens go in the request body, never in the URL path (kept out of access logs).
  publicInvite: (token: string) => request<PublicInvite>("POST", "/public/invites/lookup", { token }, { silent401: true }),
  acceptInvite: (token: string, password: string) =>
    request<{ ok: boolean; tenant_slug: string }>("POST", "/public/invites/accept", { token, password }, { silent401: true }),

  chat: (data: { message: string; conversation_id?: string; agent_id?: string }) =>
    request<ChatResponse>("POST", "/assistant/chat", data),
  conversations: () => request<Conversation[]>("GET", "/assistant/conversations"),
  conversationMessages: (id: string) => request<ConversationMessage[]>("GET", `/assistant/conversations/${enc(id)}/messages`),

  tasks: (status?: TaskStatus) => request<Task[]>("GET", `/tasks${status ? `?status=${enc(status)}` : ""}`),
  task: (id: string) => request<TaskDetail>("GET", `/tasks/${enc(id)}`),
  createTask: (data: TaskCreate) => request<Task>("POST", "/tasks", data),
  /** Phase 3: approval only queues the task; the worker executes it. */
  approveTask: (id: string) => request<{ id: string; status: TaskStatus }>("POST", `/tasks/${enc(id)}/approve`),
  cancelTask: (id: string) => request<Partial<Task> | undefined>("POST", `/tasks/${enc(id)}/cancel`),
  retryTask: (id: string) => request<Partial<Task> | undefined>("POST", `/tasks/${enc(id)}/retry`),

  documents: () => request<MemoryDocument[]>("GET", "/memory/documents"),
  createDocument: (data: MemoryDocumentCreate) => request<MemoryDocument>("POST", "/memory/documents", data),
  searchMemory: (q: string) => request<MemorySearchHit[]>("GET", `/memory/search?q=${enc(q)}`),

  integrations: () => request<Integration[]>("GET", "/integrations"),
  checkIntegration: (id: string) => request<Integration>("POST", `/integrations/${enc(id)}/health`),
  integrationTypes: () => request<IntegrationType[]>("GET", "/integrations/types"),
  integration: (id: string) => request<IntegrationDetail>("GET", `/integrations/${enc(id)}`),
  createIntegration: (data: IntegrationCreate) => request<Integration>("POST", "/integrations", data),
  updateIntegration: (id: string, data: IntegrationUpdate) => request<Integration>("PATCH", `/integrations/${enc(id)}`, data),
  setIntegrationCredentials: (id: string, secret: string) =>
    request<{ has_secret: boolean; secret_set_at: string | null }>("PUT", `/integrations/${enc(id)}/credentials`, { secret }),
  syncIntegrationTools: (id: string) => request<Capability[]>("POST", `/integrations/${enc(id)}/sync-tools`),
  updateIntegrationTool: (id: string, tool: string, data: { enabled?: boolean; level?: number }) =>
    request<Capability>("PATCH", `/integrations/${enc(id)}/tools/${enc(tool)}`, data),

  audit: (limit = 100) => request<AuditEvent[]>("GET", `/audit?limit=${limit}`),

  getBranding: () => request<BrandingSettings>("GET", "/settings/branding"),
  putBranding: (data: BrandingSettings) => request<BrandingSettings>("PUT", "/settings/branding", data),

  // Phase 4: automations
  automationsMeta: () => request<AutomationMeta>("GET", "/automations/meta"),
  automations: () => request<Automation[]>("GET", "/automations"),
  automation: (id: string) => request<AutomationDetail>("GET", `/automations/${enc(id)}`),
  createAutomation: (data: AutomationCreate) => request<Automation>("POST", "/automations", data),
  updateAutomation: (id: string, data: AutomationUpdate) => request<Automation>("PATCH", `/automations/${enc(id)}`, data),
  approveAutomation: (id: string, updatedAt: string) =>
    request<Automation>("POST", `/automations/${enc(id)}/approve`, { updated_at: updatedAt }),
  runAutomation: (id: string) => request<{ run_id: string; status: AutomationRunStatus }>("POST", `/automations/${enc(id)}/run`),
  rotateWebhookToken: (id: string) => request<{ webhook_token: string }>("POST", `/automations/${enc(id)}/webhook-token`),

  // Phase 4: notifications
  notifications: (all = false) => request<AppNotification[]>("GET", `/notifications${all ? "?all=1" : ""}`),
  unreadCount: () => request<{ count: number }>("GET", "/notifications/unread-count"),
  markNotificationRead: (id: string) => request<unknown>("POST", `/notifications/${enc(id)}/read`),
  markAllNotificationsRead: () => request<unknown>("POST", "/notifications/read-all"),
  getNotificationPolicy: () => request<NotificationPolicy>("GET", "/settings/notifications"),
  putNotificationPolicy: (data: NotificationPolicy) => request<NotificationPolicy>("PUT", "/settings/notifications", data),

  // Phase 5: indicators
  indicators: () => request<Indicator[]>("GET", "/indicators"),
  indicator: (id: string) => request<Indicator>("GET", `/indicators/${enc(id)}`),
  indicatorSeries: (id: string, days: number) => request<SeriesPoint[]>("GET", `/indicators/${enc(id)}/series?days=${days}`),
  createIndicator: (data: IndicatorCreate) => request<Indicator>("POST", "/indicators", data),
  updateIndicator: (id: string, data: IndicatorUpdate) => request<Indicator>("PATCH", `/indicators/${enc(id)}`, data),
  refreshIndicator: (id: string) => request<Indicator>("POST", `/indicators/${enc(id)}/refresh`),
  /** `params` (when any) is sent as a JSON-encoded query parameter. */
  discoverIndicator: (integrationId: string, capability: string, params?: Record<string, unknown>) =>
    request<{ paths: { path: string; value: number }[] }>(
      "GET",
      `/indicators/discover?integration_id=${enc(integrationId)}&capability=${enc(capability)}${
        params && Object.keys(params).length ? `&params=${enc(JSON.stringify(params))}` : ""
      }`,
    ),

  // Phase 5: reports
  reports: () => request<Report[]>("GET", "/reports"),
  report: (id: string) => request<ReportDetail>("GET", `/reports/${enc(id)}`),
  createReport: (data: ReportCreate) => request<Report>("POST", "/reports", data),
  updateReport: (id: string, data: Partial<ReportCreate>) => request<Report>("PATCH", `/reports/${enc(id)}`, data),
  generateReport: (id: string) => request<{ run_id: string; status: ReportRunStatus }>("POST", `/reports/${enc(id)}/generate`),
  reportRun: (id: string) => request<ReportRun>("GET", `/report-runs/${enc(id)}`),

  // Phase 5: monitoring
  monitoring: (days: number) => request<Monitoring>("GET", `/monitoring?days=${days}`),
};

const P = { unauthorizedEvent: PLATFORM_UNAUTHORIZED_EVENT };

/** Platform console (operators of the installation). Separate cookie/session from tenant users. */
export const platformApi = {
  login: (email: string, password: string, totp_code?: string) =>
    request<{ operator: PlatformOperator }>("POST", "/platform/auth/login", { email, password, ...(totp_code ? { totp_code } : {}) }, { silent401: true }),
  releaseDomain: (domain: string, reason: string) =>
    request<{ ok: boolean; tenant_id: string }>("POST", "/platform/domains/release", { domain, reason }),
  logout: () => request<unknown>("POST", "/platform/auth/logout", undefined, { silent401: true }),
  me: () => request<PlatformOperator>("GET", "/platform/me", undefined, { silent401: true }),
  tenants: () => request<PlatformTenant[]>("GET", "/platform/tenants", undefined, P),
  createTenant: (data: PlatformTenantCreate) => request<PlatformTenantCreated>("POST", "/platform/tenants", data, P),
  suspendTenant: (id: string, reason: string) => request<PlatformTenant>("POST", `/platform/tenants/${enc(id)}/suspend`, { reason }, P),
  reactivateTenant: (id: string) => request<PlatformTenant>("POST", `/platform/tenants/${enc(id)}/reactivate`, undefined, P),
  ownerInvite: (id: string) => request<{ invite_url: string; expires_at: string | null }>("POST", `/platform/tenants/${enc(id)}/owner-invite`, undefined, P),
  audit: (limit = 100) => request<PlatformAuditEvent[]>("GET", `/platform/audit?limit=${limit}`, undefined, P),
};

/** Absolute link for an invite path returned by the API (e.g. "/convite/<token>"). */
export function absoluteInviteUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** Downloads a report-run export (md|csv) through the session cookie; surfaces API errors as ApiError. */
export async function downloadReportExport(runId: string, format: "md" | "csv"): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/report-runs/${enc(runId)}/export?format=${format}`, { credentials: "include", cache: "no-store" });
  } catch {
    throw new ApiError(0, "Não foi possível conectar ao servidor.");
  }
  if (!res.ok) {
    let detail: unknown;
    try {
      detail = (await res.json())?.detail;
    } catch {
      /* non-JSON */
    }
    if (res.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(res.status, detail !== undefined ? detailToMessage(detail, res.status) : `Erro ${res.status}`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") ?? "";
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
  let filename = `relatorio-${runId.slice(0, 8)}.${format}`;
  if (m) {
    try {
      filename = decodeURIComponent(m[1]);
    } catch {
      filename = m[1];
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Fired after the user reads notifications so the sidebar badge refreshes immediately. */
export const NOTIFICATIONS_CHANGED_EVENT = "mascote:notifications-changed";

/** Like errorMessage, but keeps the server's own explanation for 403/409 when it sent one. */
export function detailedErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.status === 403 && e.message && !/^Erro \d+$/.test(e.message) && e.message !== "Forbidden") {
    return e.message;
  }
  return errorMessage(e);
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return "Você não tem permissão para esta ação.";
    return e.message;
  }
  return e instanceof Error ? e.message : "Erro inesperado.";
}
