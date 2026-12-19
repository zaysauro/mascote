"use client";

import Link from "next/link";
import { useState } from "react";
import { api, errorMessage, type Indicator } from "@/lib/api";
import { computeDelta, fmtDelta, fmtPct, fmtValue, goodTone } from "@/lib/bi";
import { fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Sparkline } from "./Charts";
import { Icon } from "./Icon";

/** Status badges for a snapshot: stale (prominent), fictitious, alert. */
export function SnapshotBadges({ stale, fictitious, alert }: { stale?: boolean | null; fictitious?: boolean | null; alert?: boolean | null }) {
  return (
    <>
      {stale && (
        <Badge tone="warning" dot>
          Desatualizado
        </Badge>
      )}
      {alert && <Badge tone="danger">Alerta</Badge>}
      {fictitious && <Badge tone="info">Dados fictícios</Badge>}
    </>
  );
}

export function DeltaLine({ value, previous, direction, unit, previousAt, tz }: {
  value: number | null | undefined;
  previous: number | null | undefined;
  direction: string | null | undefined;
  unit: string | null | undefined;
  previousAt?: string | null;
  tz?: string;
}) {
  const d = computeDelta(value, previous, direction);
  if (!d) return <span className="text-xs text-subtle">sem histórico</span>;
  return (
    <span className={`text-xs tabular-nums ${goodTone(d.good)}`} title={previousAt ? `Comparado com ${fmtDateTime(previousAt, tz)}` : undefined}>
      {d.delta > 0 ? "▲" : d.delta < 0 ? "▼" : "■"} {fmtDelta(d.delta, unit)}
      {d.pct !== null && ` (${fmtPct(d.pct)})`} <span className="text-subtle">vs. anterior</span>
    </span>
  );
}

export function IndicatorCard({ ind, tz, canManage, onUpdated }: { ind: Indicator; tz: string; canManage: boolean; onUpdated: (i: Indicator) => void }) {
  const [seriesTick, setSeriesTick] = useState(0);
  const series = useAsync(() => api.indicatorSeries(ind.id, 30), [ind.id, seriesTick]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const latest = ind.latest ?? null;
  const hasValue = latest && typeof latest.value === "number" && Number.isFinite(latest.value);
  const stale = !!latest?.stale;

  async function refresh() {
    setBusy(true);
    setErr(null);
    try {
      const updated = await api.refreshIndicator(ind.id);
      if (updated && typeof updated === "object") onUpdated(updated);
      setSeriesTick((t) => t + 1);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className={`flex flex-col rounded-lg border bg-surface ${stale ? "border-amber-500/50" : latest?.alert ? "border-red-500/40" : "border-line"}`}>
      {stale && (
        <div className="flex items-center gap-1.5 rounded-t-lg border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs font-medium text-amber-400" role="status">
          <Icon name="alert" className="h-3.5 w-3.5" />
          Desatualizado — não representa o valor atual
        </div>
      )}
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-2">
          <Link href={`/relatorios/indicadores/${ind.id}`} className="min-w-0 text-sm font-medium text-fg underline-offset-4 hover:underline">
            <span className="line-clamp-2">{ind.name}</span>
          </Link>
          <div className="flex shrink-0 flex-wrap justify-end gap-1">
            <SnapshotBadges stale={false} fictitious={latest?.fictitious} alert={latest?.alert} />
          </div>
        </div>

        {hasValue ? (
          <>
            <div className={`mt-2 text-2xl font-semibold tabular-nums tracking-tight ${stale ? "text-muted" : "text-fg"}`}>{fmtValue(latest!.value, ind.unit)}</div>
            <div className="mt-0.5">
              <DeltaLine value={latest!.value} previous={ind.previous?.value} previousAt={ind.previous?.captured_at} direction={ind.direction} unit={ind.unit} tz={tz} />
            </div>
          </>
        ) : (
          <div className="mt-2 text-sm text-subtle">Sem leitura registrada ainda.</div>
        )}

        <div className="mt-3 min-h-10">
          {series.data && series.data.length >= 2 ? (
            <Sparkline points={series.data} label={`Evolução de ${ind.name} nos últimos 30 dias`} />
          ) : series.error ? (
            <p className="text-[11px] text-subtle">Histórico indisponível.</p>
          ) : series.loading ? null : (
            <p className="text-[11px] text-subtle">Histórico insuficiente para o gráfico.</p>
          )}
        </div>

        {ind.last_error && (
          <p className="mt-2 line-clamp-2 rounded border border-red-500/25 bg-red-500/10 px-2 py-1 text-[11px] text-red-400" title={ind.last_error}>
            Última coleta falhou{ind.last_error_at ? ` (${fmtDateTime(ind.last_error_at, tz)})` : ""}: {ind.last_error}
          </p>
        )}
        {err && (
          <p className="mt-2 rounded border border-red-500/25 bg-red-500/10 px-2 py-1 text-[11px] text-red-400" role="alert">
            {err}
          </p>
        )}
      </div>

      <footer className="flex items-end justify-between gap-2 border-t border-line px-4 py-2.5">
        <div className="min-w-0 space-y-0.5 text-[11px] text-subtle">
          {hasValue ? (
            <>
              <div className="truncate" title={latest?.source ?? undefined}>
                Fonte: {latest?.source || ind.integration_name || "—"}
                {latest?.period ? ` · ${latest.period}` : ""}
              </div>
              <div className={stale ? "font-medium text-amber-400" : ""}>Atualizado em {fmtDateTime(latest?.captured_at, tz)}</div>
            </>
          ) : (
            <div className="truncate">Fonte: {ind.integration_name || ind.capability}</div>
          )}
        </div>
        {canManage && (
          <Button size="sm" variant="ghost" onClick={refresh} loading={busy} aria-label={`Atualizar ${ind.name}`}>
            {!busy && <Icon name="refresh" className="h-3.5 w-3.5" />}
            Atualizar
          </Button>
        )}
      </footer>
    </article>
  );
}
