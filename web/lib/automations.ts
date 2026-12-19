// Labels and helpers for the Phase 4 automation & notification engine (pt-BR).
import type { AutomationAction, AutomationCondition, AutomationTrigger, MetaOption } from "./api";
import type { Tone } from "./format";

export const AUTOMATION_STATUS_LABEL: Record<string, string> = {
  active: "Ativa",
  paused: "Pausada",
  pending_approval: "Aguardando aprovação",
};

export function automationStatusTone(s: string | null | undefined): Tone {
  if (s === "active") return "success";
  if (s === "pending_approval") return "warning";
  return "neutral";
}

export const RUN_STATUS_LABEL: Record<string, string> = {
  pending: "Pendente",
  running: "Executando",
  succeeded: "Sucesso",
  skipped: "Ignorada",
  failed: "Falhou",
};

export function runStatusTone(s: string | null | undefined): Tone {
  switch (s) {
    case "succeeded":
      return "success";
    case "failed":
      return "danger";
    case "running":
      return "info";
    case "pending":
      return "warning";
    default:
      return "neutral";
  }
}

export function isActiveRunStatus(s: string | null | undefined): boolean {
  return s === "pending" || s === "running";
}

export const TRIGGER_KIND_LABEL: Record<string, string> = {
  schedule: "Agendamento",
  event: "Evento",
  webhook: "Webhook",
  manual: "Manual",
};

export const ACTION_TYPE_LABEL: Record<string, string> = {
  task: "Criar tarefa",
  notify: "Notificar",
  report: "Gerar relatório",
};

export const CHANNEL_LABEL: Record<string, string> = {
  dashboard: "Painel",
  whatsapp: "WhatsApp",
  email: "E-mail",
};

export const PRIORITY_LABEL: Record<string, string> = {
  low: "Baixa",
  normal: "Normal",
  high: "Alta",
  critical: "Crítica",
};

export function priorityTone(p: string | null | undefined): Tone {
  if (p === "critical") return "danger";
  if (p === "high") return "warning";
  if (p === "low") return "neutral";
  return "info";
}

export const ROLE_LABEL: Record<string, string> = {
  owner: "Proprietário",
  manager: "Gestor",
  employee: "Colaborador",
};

export const OP_LABEL: Record<string, string> = {
  "==": "igual a",
  "!=": "diferente de",
  ">": "maior que",
  ">=": "maior ou igual a",
  "<": "menor que",
  "<=": "menor ou igual a",
  contains: "contém",
};

export const NOTIFICATION_STATUS_LABEL: Record<string, string> = {
  queued: "Na fila",
  deferred: "Adiada",
  sent: "Enviada",
  delivered: "Entregue",
  failed: "Falhou",
  skipped: "Não enviada",
};

export function notificationStatusTone(s: string | null | undefined): Tone {
  switch (s) {
    case "delivered":
    case "sent":
      return "success";
    case "failed":
      return "danger";
    case "deferred":
      return "warning";
    case "queued":
      return "info";
    default:
      return "neutral";
  }
}

/** Normalizes a meta option (string or {value|type, label}) into {value, label}. */
export function metaOption(o: MetaOption, labels: Record<string, string> = {}): { value: string; label: string } {
  if (typeof o === "string") return { value: o, label: labels[o] ?? o };
  const value = o.value ?? o.type ?? "";
  return { value, label: o.label ?? labels[value] ?? value };
}

// ---------------------------------------------------------------- cron → Portuguese

const DOW_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const DOW_LONG = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const isInt = (s: string) => /^\d+$/.test(s);
const pad = (n: number) => String(n).padStart(2, "0");

function cap(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Expands a day-of-week field into a sorted list of 0..6, or null if unsupported. */
function parseDow(f: string): number[] | null {
  if (f === "*") return null;
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range) {
      const b = Number(range[2]);
      if (b < Number(range[1]) || b > 7) return null;
      for (let d = Number(range[1]); d <= b; d++) out.add(d % 7);
    } else if (/^\d$/.test(part) && Number(part) <= 7) {
      out.add(Number(part) % 7);
    } else return null;
  }
  return [...out].sort((x, y) => x - y);
}

function describeDays(days: number[]): string {
  const key = days.join(",");
  if (key === "1,2,3,4,5") return "Seg–sex";
  if (key === "0,6") return "Sáb e dom";
  if (key === "0,1,2,3,4,5,6") return "Todos os dias";
  if (days.length === 1) return days[0] === 0 || days[0] === 6 ? `Todo ${DOW_LONG[days[0]]}` : `Toda ${DOW_LONG[days[0]]}`;
  const names = days.map((d) => DOW_SHORT[d]);
  return cap(names.slice(0, -1).join(", ") + " e " + names[names.length - 1]);
}

/**
 * Human-readable summary of common 5-field crons. Returns null when the
 * expression is not one of the patterns we can describe faithfully.
 */
export function describeCron(expr: string): string | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f;

  // Every N minutes
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && hour === "*" && dom === "*" && mon === "*" && dow === "*") return `A cada ${Number(everyMin[1])} minutos`;

  // Hourly / every N hours at minute M
  const everyHour = /^\*\/(\d+)$/.exec(hour);
  if (isInt(min) && (hour === "*" || everyHour) && dom === "*" && mon === "*" && dow === "*") {
    const m = Number(min);
    if (hour === "*") return m === 0 ? "A cada hora" : `A cada hora, no minuto ${pad(m)}`;
    const n = Number(everyHour![1]);
    return `A cada ${n} horas${m ? `, no minuto ${pad(m)}` : ""}`;
  }

  if (!isInt(min) || mon !== "*") return null;

  // Fixed times (single hour or comma-separated hours)
  if (!/^\d+(,\d+)*$/.test(hour)) return null;
  const m = Number(min);
  if (m > 59) return null;
  const hours = hour.split(",").map(Number);
  if (hours.some((h) => h > 23)) return null;
  const times = hours.map((h) => `${pad(h)}:${pad(m)}`);
  const at = times.length === 1 ? `às ${times[0]}` : `às ${times.slice(0, -1).join(", ")} e ${times[times.length - 1]}`;

  if (dom === "*" && dow === "*") return `Todos os dias ${at}`;
  if (dom === "*") {
    const days = parseDow(dow);
    return days ? `${describeDays(days)} ${at}` : null;
  }
  if (isInt(dom) && dow === "*") return `Todo dia ${Number(dom)} do mês ${at}`;
  return null;
}

export function describeTrigger(t: AutomationTrigger | null | undefined, eventLabel?: (type: string) => string, tenantTz?: string): string {
  if (!t) return "—";
  if (t.type === "schedule") {
    const human = describeCron(t.cron);
    const tz = t.timezone || tenantTz;
    return `${human ?? `Cron: ${t.cron}`}${tz ? ` (${tz})` : ""}`;
  }
  if (t.type === "event") {
    const label = eventLabel ? eventLabel(t.event) : t.event;
    const filter = t.filter && Object.keys(t.filter).length ? ` · filtro: ${Object.entries(t.filter).map(([k, v]) => `${k} = ${String(v)}`).join(", ")}` : "";
    return `Quando: ${label}${filter}`;
  }
  if (t.type === "webhook") return "Webhook externo";
  return "—";
}

export function describeAction(a: AutomationAction | null | undefined): string {
  if (!a) return "—";
  if (a.type === "task") return "Criar tarefa";
  if (a.type === "notify") return `Notificar via ${CHANNEL_LABEL[a.channel] ?? a.channel}`;
  if (a.type === "report") return `Gerar relatório (${CHANNEL_LABEL[a.channel] ?? a.channel})`;
  return "—";
}

export function describeCondition(c: AutomationCondition): string {
  const op = OP_LABEL[c.op] ?? c.op;
  const v = typeof c.value === "string" ? `"${c.value}"` : JSON.stringify(c.value);
  if (c.source === "capability") return `${c.capability} → ${c.path} ${op} ${v}`;
  return `payload.${c.path} ${op} ${v}`;
}

/** Template variables accepted in notify title/message. */
export const TEMPLATE_VARS = ["{{payload.<campo>}}", "{{automation.name}}", "{{run.date}}", "{{run.time}}"];

/** Parses a condition value typed as text: numbers and booleans become typed, everything else stays a string. */
export function parseConditionValue(raw: string): unknown {
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (s !== "" && !isNaN(Number(s))) return Number(s);
  return raw;
}

export function runNotificationsCount(n: number | unknown[] | null | undefined): number | null {
  if (typeof n === "number") return n;
  if (Array.isArray(n)) return n.length;
  return null;
}
