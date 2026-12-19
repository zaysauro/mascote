"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card, Stat } from "@/components/Card";
import { BarChart } from "@/components/Charts";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api } from "@/lib/api";
import { NOTIFICATION_STATUS_LABEL, notificationStatusTone, RUN_STATUS_LABEL, runStatusTone } from "@/lib/automations";
import { fmtDateTime, fmtInt, fmtMs, fmtUsd, INTEGRATION_STATUS_LABEL, statusTone, TASK_STATUS_LABEL, type Tone } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const PERIODS = [1, 7, 30] as const;
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const BAR: Record<Tone, string> = {
  neutral: "bg-surface-3",
  brand: "bg-brand",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  danger: "bg-red-500",
  info: "bg-sky-500",
};

function Distribution({ counts, labels, tone, emptyLabel }: {
  counts: Record<string, number> | undefined;
  labels: Record<string, string>;
  tone: (s: string) => Tone;
  emptyLabel: string;
}) {
  const entries = Object.entries(counts ?? {}).filter(([, v]) => n(v) > 0);
  const total = entries.reduce((a, [, v]) => a + n(v), 0);
  if (total === 0) return <p className="text-sm text-subtle">{emptyLabel}</p>;
  return (
    <ul className="space-y-2.5">
      {entries
        .sort((a, b) => n(b[1]) - n(a[1]))
        .map(([k, v]) => (
          <li key={k} className="grid grid-cols-[9rem_1fr_3rem] items-center gap-3 text-sm">
            <span className="truncate text-muted">{labels[k] ?? k}</span>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="presentation">
              <div className={`h-full rounded-full ${BAR[tone(k)] ?? "bg-brand"}`} style={{ width: `${(n(v) / total) * 100}%` }} />
            </div>
            <span className="text-right tabular-nums text-fg">{fmtInt(n(v))}</span>
          </li>
        ))}
    </ul>
  );
}

function Mini({ label, value, tone }: { label: string; value: ReactNode; tone?: "danger" | "warning" }) {
  return (
    <div className="rounded-md border border-line bg-surface-2 p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-1 text-lg font-semibold tabular-nums ${tone === "danger" ? "text-red-400" : tone === "warning" ? "text-amber-400" : "text-fg"}`}>{value}</dd>
    </div>
  );
}

function taskTone(s: string): Tone {
  return statusTone(s);
}

const TOOL_OUTCOME_LABEL: Record<string, string> = { success: "Sucesso", denied: "Negada", error: "Erro", pending_approval: "Aguardando aprovação" };
const toolTone = (s: string): Tone => (s === "success" ? "success" : s === "denied" ? "warning" : s === "error" ? "danger" : "info");

export default function MonitoringPage() {
  const { session, canAny } = useSession();
  const tz = session.tenant.timezone;
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7);
  const [metric, setMetric] = useState<"cost" | "calls">("cost");
  const { data, error, loading, reload } = useAsync(() => api.monitoring(days), [days]);

  const header = (
    <PageHeader
      title="Monitoramento"
      description="Saúde e consumo da plataforma: uso de IA, ferramentas, tarefas, automações, notificações e integrações."
      actions={
        <>
          <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="Período">
            {PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={days === p}
                onClick={() => setDays(p)}
                className={`rounded px-2.5 py-1 text-xs transition-colors ${days === p ? "bg-surface-3 text-fg" : "text-muted hover:text-fg"}`}
              >
                {p === 1 ? "24 horas" : `${p} dias`}
              </button>
            ))}
          </div>
          <Button size="sm" onClick={reload} loading={loading} aria-label="Atualizar">
            <Icon name="refresh" className="h-3.5 w-3.5" />
          </Button>
        </>
      }
    />
  );

  if (!data) {
    return (
      <>
        {header}
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : <Loading />}</Card>
      </>
    );
  }

  const llm = data.llm ?? {};
  const tokens = n(llm.input_tokens) + n(llm.output_tokens);
  const byDay = llm.by_day ?? [];
  const byModel = llm.by_model ?? [];
  const tools = data.tools ?? {};
  const tasks = data.tasks ?? {};
  const autos = data.automations ?? {};
  const notifs = data.notifications ?? {};
  const integrations = data.integrations ?? [];
  const inds = data.indicators;
  const fmtDay = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
    return m ? `${m[3]}/${m[2]}` : d;
  };
  const failureRate = typeof tasks.failure_rate === "number" ? tasks.failure_rate : null;
  const failurePct = failureRate === null ? null : failureRate <= 1 ? failureRate * 100 : failureRate;

  return (
    <>
      {header}
      {error && (
        <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
          Falha ao atualizar: {error}. Exibindo os últimos dados recebidos.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Chamadas ao modelo" value={fmtInt(llm.calls)} />
        <Stat label="Custo estimado" value={fmtUsd(llm.cost_usd)} hint="USD" />
        <Stat label="Tokens" value={fmtInt(tokens)} hint={`${fmtInt(llm.input_tokens)} entrada · ${fmtInt(llm.output_tokens)} saída`} />
        <Stat label="Latência p50" value={fmtMs(llm.latency_p50_ms)} />
        <Stat label="Latência p95" value={fmtMs(llm.latency_p95_ms)} />
        <Stat label="Erros do modelo" value={<span className={n(llm.errors) > 0 ? "text-red-400" : ""}>{fmtInt(llm.errors)}</span>} />
      </div>

      <Card
        className="mt-4"
        title="Uso de IA por dia"
        description={metric === "cost" ? "Custo estimado (USD)" : "Chamadas ao modelo"}
        actions={
          <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="Métrica do gráfico">
            {(
              [
                ["cost", "Custo"],
                ["calls", "Chamadas"],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={metric === k}
                onClick={() => setMetric(k)}
                className={`rounded px-2 py-0.5 text-xs transition-colors ${metric === k ? "bg-surface-3 text-fg" : "text-muted hover:text-fg"}`}
              >
                {l}
              </button>
            ))}
          </div>
        }
      >
        {byDay.length === 0 || byDay.every((d) => n(d.calls) === 0 && n(d.cost_usd) === 0) ? (
          <EmptyState icon="chart" title="Sem uso de IA no período" />
        ) : (
          <BarChart
            label={`${metric === "cost" ? "Custo" : "Chamadas"} por dia nos últimos ${days} dia(s)`}
            format={(v) => (metric === "cost" ? fmtUsd(v) : fmtInt(Math.round(v)))}
            bars={byDay.map((d) => ({
              key: d.day,
              label: fmtDay(d.day),
              value: metric === "cost" ? n(d.cost_usd) : n(d.calls),
              tooltip: `${fmtDay(d.day)}: ${fmtInt(d.calls)} chamadas · ${fmtUsd(d.cost_usd)} · ${fmtInt(d.tokens)} tokens`,
            }))}
          />
        )}
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Por modelo" bodyClassName="">
          <Table
            rows={[...byModel].sort((a, b) => n(b.cost_usd) - n(a.cost_usd))}
            rowKey={(m) => `${m.provider}/${m.model}`}
            empty={<EmptyState icon="sparkle" title="Nenhuma chamada no período" />}
            columns={[
              {
                key: "model",
                header: "Modelo",
                render: (m) => (
                  <div>
                    <div className="text-fg">{m.model}</div>
                    <div className="text-xs text-subtle">{m.provider}</div>
                  </div>
                ),
              },
              { key: "calls", header: "Chamadas", className: "text-right", render: (m) => <span className="tabular-nums">{fmtInt(m.calls)}</span> },
              { key: "tokens", header: "Tokens", className: "text-right", render: (m) => <span className="tabular-nums">{fmtInt(m.tokens)}</span> },
              { key: "cost", header: "Custo", className: "text-right", render: (m) => <span className="tabular-nums">{fmtUsd(m.cost_usd)}</span> },
            ]}
          />
        </Card>

        <Card title="Ferramentas" description={`${fmtInt(tools.calls)} chamadas no período`}>
          <Distribution counts={tools.by_outcome as Record<string, number> | undefined} labels={TOOL_OUTCOME_LABEL} tone={toolTone} emptyLabel="Nenhuma chamada de ferramenta no período." />
          {(tools.top ?? []).length > 0 && (
            <div className="-mx-4 -mb-4 mt-4 border-t border-line">
              <Table
                rows={tools.top ?? []}
                rowKey={(t) => t.tool}
                columns={[
                  { key: "tool", header: "Ferramenta mais usada", render: (t) => <code className="font-mono text-xs">{t.tool}</code> },
                  { key: "calls", header: "Chamadas", className: "text-right", render: (t) => <span className="tabular-nums">{fmtInt(t.calls)}</span> },
                  {
                    key: "errors",
                    header: "Erros",
                    className: "text-right",
                    render: (t) => <span className={`tabular-nums ${n(t.errors) > 0 ? "text-red-400" : "text-muted"}`}>{fmtInt(t.errors)}</span>,
                  },
                ]}
              />
            </div>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Tarefas" description={`${fmtInt(tasks.created)} criadas no período`}>
          <dl className="mb-4 grid grid-cols-2 gap-3">
            <Mini
              label="Taxa de falha"
              value={failurePct === null ? "—" : `${failurePct.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`}
              tone={failurePct !== null && failurePct > 10 ? "danger" : undefined}
            />
            <Mini label="Duração média" value={typeof tasks.avg_duration_s === "number" ? fmtMs(tasks.avg_duration_s * 1000) : "—"} />
          </dl>
          <Distribution counts={tasks.by_status} labels={TASK_STATUS_LABEL} tone={taskTone} emptyLabel="Nenhuma tarefa no período." />
        </Card>

        <Card title="Automações" description={`${fmtInt(autos.runs)} execuções no período`}>
          <Distribution counts={autos.by_status} labels={RUN_STATUS_LABEL} tone={(s) => runStatusTone(s)} emptyLabel="Nenhuma execução no período." />
        </Card>

        <Card
          title="Notificações"
          description={`${fmtInt(notifs.total)} no período`}
          actions={n(notifs.simulated) > 0 ? <Badge tone="info">{fmtInt(notifs.simulated)} simulada(s)</Badge> : undefined}
        >
          <Distribution counts={notifs.by_status} labels={NOTIFICATION_STATUS_LABEL} tone={(s) => notificationStatusTone(s)} emptyLabel="Nenhuma notificação no período." />
          {n(notifs.simulated) > 0 && <p className="mt-3 text-xs text-subtle">Simuladas: canais externos em modo de teste — nada saiu do sistema.</p>}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title="Integrações" description="Status do último health check" bodyClassName="">
          {integrations.length === 0 ? (
            <EmptyState icon="plug" title="Nenhuma integração configurada" />
          ) : (
            <ul className="divide-y divide-line">
              {integrations.map((it) => (
                <li key={it.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm text-fg">
                      {canAny(["integrations.read", "integrations.manage"]) ? (
                        <Link href={`/integracoes/${it.id}`} className="underline-offset-4 hover:underline">
                          {it.name}
                        </Link>
                      ) : (
                        it.name
                      )}
                    </div>
                    <div className="text-xs text-subtle">{it.kind}</div>
                    {it.last_error && <p className="mt-1 line-clamp-2 max-w-lg text-xs text-red-400">{it.last_error}</p>}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-subtle">{it.last_check_at ? `Verificado em ${fmtDateTime(it.last_check_at, tz)}` : "Nunca verificado"}</span>
                    <Badge tone={statusTone(it.status)} dot>
                      {INTEGRATION_STATUS_LABEL[it.status] ?? it.status}
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-4">
          <Card title="Indicadores" actions={canAny(["reports.read", "reports.manage"]) ? <Link href="/relatorios" className="text-xs text-accent underline-offset-4 hover:underline">Abrir</Link> : undefined}>
            {inds ? (
              <dl className="grid grid-cols-2 gap-3">
                <Mini label="Total" value={fmtInt(inds.total)} />
                <Mini label="Desatualizados" value={fmtInt(inds.stale)} tone={n(inds.stale) > 0 ? "warning" : undefined} />
                <Mini label="Em alerta" value={fmtInt(inds.alerting)} tone={n(inds.alerting) > 0 ? "danger" : undefined} />
                <Mini label="Com erro" value={fmtInt(inds.errors)} tone={n(inds.errors) > 0 ? "danger" : undefined} />
              </dl>
            ) : (
              <p className="text-sm text-subtle">Dados de indicadores indisponíveis.</p>
            )}
          </Card>

          <Card
            title="Worker"
            actions={
              data.worker ? (
                <Badge tone={data.worker.online ? "success" : "danger"} dot>
                  {data.worker.online ? "Online" : "Offline"}
                </Badge>
              ) : undefined
            }
          >
            {data.worker ? (
              <p className="text-sm text-muted">Último sinal: {data.worker.last_seen ? fmtDateTime(data.worker.last_seen, tz) : "nunca"}</p>
            ) : (
              <p className="text-sm text-subtle">Status do worker indisponível.</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
