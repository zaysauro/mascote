// Labels and formatting helpers for the Phase 5 BI module (indicators, reports, monitoring). pt-BR.
import type { Tone } from "./format";

const LOCALE = "pt-BR";

export const UNIT_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Número (sem unidade)" },
  { value: "BRL", label: "Reais (R$)" },
  { value: "%", label: "Percentual (%)" },
  { value: "un", label: "Unidades (un)" },
];

export const DIRECTION_LABEL: Record<string, string> = {
  up: "Quanto maior, melhor",
  down: "Quanto menor, melhor",
};

export const ALERT_OPS = [">", ">=", "<", "<=", "==", "!="] as const;

export const REFRESH_PRESETS: { label: string; cron: string }[] = [
  { label: "A cada hora", cron: "0 * * * *" },
  { label: "A cada 15 minutos", cron: "*/15 * * * *" },
  { label: "Diariamente às 8h", cron: "0 8 * * *" },
];

export const REPORT_RUN_STATUS_LABEL: Record<string, string> = {
  pending: "Na fila",
  running: "Gerando",
  succeeded: "Concluído",
  failed: "Falhou",
};

export function reportRunTone(s: string | null | undefined): Tone {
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

export function isActiveReportRun(s: string | null | undefined): boolean {
  return s === "pending" || s === "running";
}

export const REPORT_TRIGGER_LABEL: Record<string, string> = {
  manual: "Manual",
  automation: "Automação",
};

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function fmtNumber(v: number, maxDigits = 2): string {
  return v.toLocaleString(LOCALE, { maximumFractionDigits: maxDigits });
}

/** Formats an indicator value with its unit (BRL → R$, % → 12,5%, un → 10 un). Value is taken as-is (no scaling). */
export function fmtValue(v: number | null | undefined, unit: string | null | undefined): string {
  if (!isNum(v)) return "—";
  const u = (unit ?? "").trim();
  if (u === "BRL") return v.toLocaleString(LOCALE, { style: "currency", currency: "BRL", maximumFractionDigits: 2 });
  if (u === "USD") return v.toLocaleString(LOCALE, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  if (u === "%") return `${fmtNumber(v)}%`;
  if (!u) return fmtNumber(v);
  return `${fmtNumber(v)} ${u}`;
}

/** Compact axis label (1,2 mil / 3,4 mi) keeping the unit symbol. */
export function fmtCompact(v: number, unit: string | null | undefined): string {
  const u = (unit ?? "").trim();
  const n = v.toLocaleString(LOCALE, { notation: "compact", maximumFractionDigits: 1 });
  if (u === "BRL") return `R$ ${n}`;
  if (u === "USD") return `US$ ${n}`;
  if (u === "%") return `${n}%`;
  return n;
}

/** Signed difference with unit ("+R$ 1.200,00", "−3,5 p.p." for percent units). */
export function fmtDelta(delta: number, unit: string | null | undefined): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const abs = Math.abs(delta);
  const u = (unit ?? "").trim();
  if (u === "%") return `${sign}${fmtNumber(abs)} p.p.`;
  return `${sign}${fmtValue(abs, unit)}`;
}

export function fmtPct(p: number | null | undefined): string {
  if (!isNum(p)) return "";
  const sign = p > 0 ? "+" : p < 0 ? "−" : "";
  return `${sign}${Math.abs(p).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}%`;
}

/** Whether a change is good given the indicator direction. null = unchanged or unknown direction. */
export function deltaIsGood(delta: number, direction: string | null | undefined): boolean | null {
  if (delta === 0) return null;
  if (direction === "down") return delta < 0;
  if (direction === "up" || !direction) return delta > 0;
  return null;
}

export function goodTone(good: boolean | null | undefined): string {
  if (good === true) return "text-emerald-400";
  if (good === false) return "text-red-400";
  return "text-muted";
}

export interface DeltaInfo {
  delta: number;
  pct: number | null;
  good: boolean | null;
}

export function computeDelta(latest: number | null | undefined, previous: number | null | undefined, direction: string | null | undefined): DeltaInfo | null {
  if (!isNum(latest) || !isNum(previous)) return null;
  const delta = latest - previous;
  const pct = previous !== 0 ? (delta / Math.abs(previous)) * 100 : null;
  return { delta, pct, good: deltaIsGood(delta, direction) };
}

export function describeAlert(alert: { op: string; value: number } | null | undefined, unit: string | null | undefined): string {
  if (!alert) return "Sem alerta";
  return `Alerta quando ${alert.op} ${fmtValue(alert.value, unit)}`;
}

/** Parses the params editor rows into an object (numbers/booleans typed). */
export function rowsToParams(rows: { key: string; value: string }[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) continue;
    const s = r.value.trim();
    out[k] = s === "true" ? true : s === "false" ? false : s !== "" && !isNaN(Number(s)) ? Number(s) : r.value;
  }
  return out;
}
