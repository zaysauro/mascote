const LOCALE = "pt-BR";

export function fmtDateTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short", timeZone });
  } catch {
    return d.toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" });
  }
}

export function fmtTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone });
  } catch {
    return d.toLocaleTimeString(LOCALE);
  }
}

export function fmtInt(n: number | null | undefined): string {
  return (n ?? 0).toLocaleString(LOCALE);
}

export function fmtUsd(n: number | null | undefined): string {
  const v = n ?? 0;
  return v.toLocaleString(LOCALE, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: v !== 0 && Math.abs(v) < 0.01 ? 4 : 2 });
}

export function fmtMs(n: number | null | undefined): string {
  const v = n ?? 0;
  return v >= 1000 ? `${(v / 1000).toLocaleString(LOCALE, { maximumFractionDigits: 2 })} s` : `${Math.round(v)} ms`;
}

export const TASK_STATUS_LABEL: Record<string, string> = {
  pending: "Pendente",
  planning: "Planejando",
  running: "Executando",
  waiting_approval: "Aguardando aprovação",
  completed: "Concluída",
  failed: "Falhou",
  cancelled: "Cancelada",
};

export type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

export function statusTone(status: string | null | undefined): Tone {
  switch ((status || "").toLowerCase()) {
    case "completed":
    case "ok":
    case "healthy":
    case "connected":
    case "active":
    case "success":
      return "success";
    case "waiting_approval":
    case "degraded":
    case "pending":
    case "unknown":
    case "not_configured":
    case "unconfigured":
    case "disabled":
      return "warning";
    case "failed":
    case "error":
    case "down":
    case "denied":
    case "failure":
      return "danger";
    case "running":
    case "planning":
      return "info";
    default:
      return "neutral";
  }
}

export const TASK_KIND_LABEL: Record<string, string> = {
  action: "Ação",
  objective: "Objetivo",
};

export const STEP_STATUS_LABEL: Record<string, string> = {
  success: "Sucesso",
  error: "Erro",
  denied: "Negado",
  waiting_approval: "Aguardando aprovação",
  approved: "Aprovado",
};

/** Task statuses during which the worker may still change the task (UI polls). */
export const ACTIVE_TASK_STATUSES = ["pending", "planning", "running"] as const;

export function isActiveTaskStatus(s: string | null | undefined): boolean {
  return (ACTIVE_TASK_STATUSES as readonly string[]).includes(s ?? "");
}

export const LEVEL_LABEL: Record<number, string> = {
  1: "Leitura",
  2: "Interno",
  3: "Impacto (aprovação)",
  4: "Crítico (aprovação de outra pessoa)",
};

export function levelTone(level: number): Tone {
  if (level >= 4) return "danger";
  if (level === 3) return "warning";
  if (level === 2) return "info";
  return "neutral";
}

export const INTEGRATION_STATUS_LABEL: Record<string, string> = {
  unconfigured: "Não configurada",
  not_configured: "Não configurada",
  ok: "OK",
  healthy: "Saudável",
  connected: "Conectada",
  degraded: "Degradada",
  error: "Erro",
  down: "Fora do ar",
  unknown: "Desconhecido",
  disabled: "Desativada",
};

/** Compact single-line JSON for tool inputs. */
export function compactJson(v: unknown): string {
  if (v === undefined) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
