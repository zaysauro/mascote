// Typed client for the MUSE backend. Mirrors docs/API_CONTRACT.md (v0 + Phase 3 v1).
// All calls go to same-origin `/api/*` (proxied by next.config rewrites) so the
// httpOnly `muse_session` cookie is sent automatically.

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
}

export interface UserCreate {
  name: string;
  email: string;
  password: string;
  department_id?: string;
  roles: string[];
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

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const UNAUTHORIZED_EVENT = "muse:unauthorized";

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

async function request<T>(method: string, path: string, body?: unknown, opts: { silent401?: boolean } = {}): Promise<T> {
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
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    const msg =
      detail !== undefined
        ? detailToMessage(detail, res.status)
        : res.status >= 500
          ? "Erro interno do servidor."
          : `Erro ${res.status}`;
    throw new ApiError(res.status, msg);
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
  createUser: (data: UserCreate) => request<User>("POST", "/users", data),
  departments: () => request<Department[]>("GET", "/departments"),
  createDepartment: (data: { name: string; description?: string }) => request<Department>("POST", "/departments", data),
  roles: () => request<Role[]>("GET", "/roles"),

  agents: () => request<Agent[]>("GET", "/agents"),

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
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return "Você não tem permissão para esta ação.";
    return e.message;
  }
  return e instanceof Error ? e.message : "Erro inesperado.";
}
