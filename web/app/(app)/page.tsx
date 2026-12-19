"use client";

import Link from "next/link";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card, Stat } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { OnboardingChecklist } from "@/components/OnboardingChecklist";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { api, type TaskStatus } from "@/lib/api";
import { fmtDateTime, fmtInt, fmtMs, fmtUsd, statusTone, TASK_STATUS_LABEL } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const STATUS_ORDER: TaskStatus[] = ["pending", "planning", "running", "waiting_approval", "completed", "failed", "cancelled"];

export default function OverviewPage() {
  const { session, canAny } = useSession();
  const tz = session.tenant.timezone;
  const { data, error, loading, reload } = useAsync(() => api.overview());

  const header = (
    <PageHeader
      title="Overview"
      description={`Visão geral da operação de ${session.tenant.name}.`}
      actions={
        <>
          {data && (
            <span className="flex items-center gap-1.5 text-xs text-subtle">
              <Icon name="clock" className="h-3.5 w-3.5" />
              Gerado em {fmtDateTime(data.generated_at, tz)}
            </span>
          )}
          <Button size="sm" onClick={reload} loading={loading} aria-label="Atualizar">
            <Icon name="refresh" className="h-3.5 w-3.5" />
            Atualizar
          </Button>
        </>
      }
    />
  );

  const onboarding = <OnboardingChecklist enabled={canAny(["settings.manage", "users.manage"])} />;

  if (!data) {
    return (
      <>
        {header}
        {onboarding}
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : <Loading />}</Card>
      </>
    );
  }

  // Phase 4 counters: only render values the backend actually returned.
  const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const autoStats = (
    [
      ["Automações ativas", data.automations?.active, undefined],
      ["Aguardando aprovação", data.automations?.pending_approval, undefined],
      ["Execuções", data.automations?.runs_24h, "últimas 24h"],
      ["Execuções com falha", data.automations?.failed_24h, "últimas 24h"],
    ] as const
  ).filter(([, v]) => num(v));
  const notifStats = (
    [
      ["Notificações na fila", data.notifications?.queued, undefined],
      ["Notificações com falha", data.notifications?.failed_24h, "últimas 24h"],
    ] as const
  ).filter(([, v]) => num(v));

  const tasksTotal = STATUS_ORDER.reduce((acc, s) => acc + (data.tasks_by_status?.[s] ?? 0), 0);

  return (
    <>
      {header}
      {onboarding}
      {error && (
        <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
          Falha ao atualizar: {error}. Exibindo os últimos dados recebidos.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Usuários" value={fmtInt(data.counts.users)} />
        <Stat label="Departamentos" value={fmtInt(data.counts.departments)} />
        <Stat label="Agentes" value={fmtInt(data.counts.agents)} />
        <Stat label="Documentos" value={fmtInt(data.counts.documents)} />
        <Stat label="Conversas" value={fmtInt(data.counts.conversations)} />
        <Stat label="Eventos de auditoria" value={fmtInt(data.audit_events_24h)} hint="últimas 24h" />
      </div>

      {(autoStats.length > 0 || notifStats.length > 0) && (
        <div className={`mt-4 grid gap-4 ${autoStats.length > 0 && notifStats.length > 0 ? "lg:grid-cols-[2fr_1fr]" : ""}`}>
          {autoStats.length > 0 && (
            <Card title="Automações" description="Motor de automações" actions={canAny(["automations.read", "automations.manage"]) && <Link href="/automacoes" className="text-xs text-accent underline-offset-4 hover:underline">Ver todas</Link>}>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {autoStats.map(([k, v, hint]) => (
                  <div key={k} className="rounded-md border border-line bg-surface-2 p-3">
                    <dt className="text-xs text-muted">{k}</dt>
                    <dd className={`mt-1 text-lg font-semibold tabular-nums ${k === "Execuções com falha" && (v as number) > 0 ? "text-red-400" : k === "Aguardando aprovação" && (v as number) > 0 ? "text-amber-400" : ""}`}>
                      {fmtInt(v as number)}
                    </dd>
                    {hint && <div className="text-[11px] text-subtle">{hint}</div>}
                  </div>
                ))}
              </dl>
            </Card>
          )}
          {notifStats.length > 0 && (
            <Card title="Notificações" description="Entrega de mensagens" actions={<Link href="/notificacoes" className="text-xs text-accent underline-offset-4 hover:underline">Abrir</Link>}>
              <dl className="grid grid-cols-2 gap-3">
                {notifStats.map(([k, v, hint]) => (
                  <div key={k} className="rounded-md border border-line bg-surface-2 p-3">
                    <dt className="text-xs text-muted">{k}</dt>
                    <dd className={`mt-1 text-lg font-semibold tabular-nums ${k === "Notificações com falha" && (v as number) > 0 ? "text-red-400" : ""}`}>{fmtInt(v as number)}</dd>
                    {hint && <div className="text-[11px] text-subtle">{hint}</div>}
                  </div>
                ))}
              </dl>
            </Card>
          )}
        </div>
      )}

      {data.indicators && num(data.indicators.total) && (
        <Card
          className="mt-4"
          title="Indicadores"
          description="Indicadores de negócio acompanhados"
          actions={canAny(["reports.read", "reports.manage"]) && <Link href="/relatorios" className="text-xs text-accent underline-offset-4 hover:underline">Ver indicadores</Link>}
        >
          <dl className="grid grid-cols-3 gap-3">
            {(
              [
                ["Total", data.indicators.total, ""],
                ["Em alerta", data.indicators.alerting, "text-red-400"],
                ["Desatualizados", data.indicators.stale, "text-amber-400"],
              ] as const
            ).map(([k, v, warn]) => (
              <div key={k} className="rounded-md border border-line bg-surface-2 p-3">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className={`mt-1 text-lg font-semibold tabular-nums ${warn && num(v) && v > 0 ? warn : ""}`}>{num(v) ? fmtInt(v) : "—"}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}

      <Card
        className="mt-4"
        title="Worker de tarefas"
        description="Processo em segundo plano que executa as tarefas dos agentes"
        actions={
          data.worker ? (
            <Badge tone={data.worker.online ? "success" : "danger"} dot>
              {data.worker.online ? "Online" : "Offline"}
            </Badge>
          ) : undefined
        }
      >
        {data.worker ? (
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              ["Último sinal", data.worker.last_seen ? fmtDateTime(data.worker.last_seen, tz) : "Nunca"],
              ["Na fila", fmtInt(data.worker.queue_pending)],
              ["Em execução", fmtInt(data.worker.queue_running)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-md border border-line bg-surface-2 p-3">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-subtle">Status do worker indisponível nesta versão do servidor.</p>
        )}
        {data.worker && !data.worker.online && data.worker.queue_pending > 0 && (
          <p className="mt-3 rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
            Há tarefas na fila, mas o worker está offline. Elas serão executadas quando ele voltar.
          </p>
        )}
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Tarefas por status" description={`${fmtInt(tasksTotal)} tarefas no total`}>
          <ul className="space-y-2.5">
            {STATUS_ORDER.map((s) => {
              const n = data.tasks_by_status?.[s] ?? 0;
              const pct = tasksTotal > 0 ? (n / tasksTotal) * 100 : 0;
              return (
                <li key={s} className="grid grid-cols-[10rem_1fr_3rem] items-center gap-3 text-sm">
                  <span className="truncate text-muted">{TASK_STATUS_LABEL[s]}</span>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-right tabular-nums text-fg">{fmtInt(n)}</span>
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Uso de IA" description="Últimas 24 horas">
          <dl className="grid grid-cols-2 gap-4">
            {[
              ["Chamadas ao modelo", fmtInt(data.llm.calls_24h)],
              ["Tokens", fmtInt(data.llm.tokens_24h)],
              ["Custo estimado", fmtUsd(data.llm.cost_usd_24h)],
              ["Latência média", fmtMs(data.llm.avg_latency_ms_24h)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-md border border-line bg-surface-2 p-3">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      <Card className="mt-4" title="Integrações" description="Status reportado pelo último health check" bodyClassName="">
        {data.integrations.length === 0 ? (
          <EmptyState icon="plug" title="Nenhuma integração configurada" />
        ) : (
          <ul className="divide-y divide-line">
            {data.integrations.map((it) => (
              <li key={it.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate text-sm text-fg">{it.name}</div>
                  <div className="text-xs text-subtle">{it.kind}</div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-subtle">
                    {it.last_check_at ? `Verificado em ${fmtDateTime(it.last_check_at, tz)}` : "Nunca verificado"}
                  </span>
                  <Badge tone={statusTone(it.status)} dot>
                    {it.status}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
