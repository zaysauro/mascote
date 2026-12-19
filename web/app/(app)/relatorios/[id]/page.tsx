"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { SnapshotBadges } from "@/components/IndicatorCard";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading, Spinner } from "@/components/States";
import { Table } from "@/components/Table";
import { api, errorMessage } from "@/lib/api";
import { fmtValue, isActiveReportRun, REPORT_RUN_STATUS_LABEL, REPORT_TRIGGER_LABEL, reportRunTone } from "@/lib/bi";
import { fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const POLL_MS = 4000;

export default function ReportDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const router = useRouter();
  const { session, can, canAny } = useSession();
  const tz = session.tenant.timezone;
  const canManage = can("reports.manage");
  const { data, error, loading, reload, setData } = useAsync(() => api.report(id), [id]);
  const indicators = useAsync(() => api.indicators());
  const agents = useAsync(() => api.agents(), [], !!data?.agent_id && canAny(["agents.read", "agents.manage"]));
  const [generating, setGenerating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const runs = data?.runs ?? [];
  const active = runs.some((r) => isActiveReportRun(r.status));

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      api
        .report(id)
        .then((d) => alive && setData(() => d))
        .catch(() => undefined)
        .finally(() => {
          if (alive) timer = setTimeout(tick, POLL_MS);
        });
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [active, id, setData]);

  async function generate() {
    setGenerating(true);
    setActionError(null);
    try {
      const r = await api.generateReport(id);
      if (r?.run_id) router.push(`/relatorios/execucoes/${r.run_id}`);
      else {
        setGenerating(false);
        reload();
      }
    } catch (e) {
      setActionError(errorMessage(e));
      setGenerating(false);
    }
  }

  const back = (
    <Link href="/relatorios" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      ← Relatórios
    </Link>
  );

  if (!data) {
    return (
      <>
        {back}
        <PageHeader title="Relatório" />
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : <EmptyState title="Relatório não encontrado" />}</Card>
      </>
    );
  }

  const r = data;
  const byId = new Map((indicators.data ?? []).map((i) => [i.id, i]));
  const agentName = r.agent_id ? (agents.data?.find((a) => a.id === r.agent_id)?.name ?? r.agent_id.slice(0, 8)) : "Padrão";
  const sortedRuns = [...runs].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  return (
    <>
      {back}
      <PageHeader
        title={r.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {r.description && <span>{r.description}</span>}
            {active && (
              <span className="inline-flex items-center gap-1.5 text-xs text-subtle">
                <Spinner className="h-3 w-3" /> Geração em andamento
              </span>
            )}
          </span>
        }
        actions={
          <>
            <Button onClick={reload} loading={loading} aria-label="Recarregar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
            {canManage && (
              <Button variant="primary" onClick={generate} loading={generating}>
                {!generating && <Icon name="zap" className="h-3.5 w-3.5" />}
                Gerar agora
              </Button>
            )}
          </>
        }
      />

      {(actionError || error) && (
        <div className="mb-4 space-y-2">
          <InlineError message={actionError} />
          {error && <InlineError message={`Falha ao atualizar: ${error}. Exibindo os últimos dados recebidos.`} />}
        </div>
      )}

      <div className="mb-4 grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title="Indicadores incluídos" description={`${r.indicator_ids?.length ?? 0} indicador(es)`} bodyClassName="">
          {indicators.error && (
            <div className="p-4">
              <InlineError message={`Não foi possível carregar os indicadores: ${indicators.error}`} />
            </div>
          )}
          {(r.indicator_ids ?? []).length === 0 ? (
            <EmptyState icon="chart" title="Nenhum indicador" />
          ) : (
            <ul className="divide-y divide-line">
              {(r.indicator_ids ?? []).map((iid) => {
                const ind = byId.get(iid);
                const v = ind?.latest?.value;
                return (
                  <li key={iid} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                    <div className="min-w-0">
                      {ind ? (
                        <Link href={`/relatorios/indicadores/${iid}`} className="text-sm text-fg underline-offset-4 hover:underline">
                          {ind.name}
                        </Link>
                      ) : (
                        <span className="text-sm text-subtle">{indicators.loading ? "Carregando…" : `Indicador ${iid.slice(0, 8)} (sem acesso ou removido)`}</span>
                      )}
                      {ind?.latest?.captured_at && (
                        <div className="text-[11px] text-subtle">
                          {ind.latest.source || ind.integration_name || "—"} · {fmtDateTime(ind.latest.captured_at, tz)}
                        </div>
                      )}
                    </div>
                    {ind && (
                      <div className="flex items-center gap-2">
                        <SnapshotBadges stale={ind.latest?.stale} fictitious={ind.latest?.fictitious} alert={ind.latest?.alert} />
                        {typeof v === "number" && ind.latest?.captured_at && <span className="text-sm tabular-nums text-fg">{fmtValue(v, ind.unit)}</span>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Configuração">
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs text-muted">Análise gerada por IA</dt>
              <dd className="mt-0.5 text-fg">{r.include_analysis ? "Incluída" : "Não incluída"}</dd>
            </div>
            {r.include_analysis && (
              <div>
                <dt className="text-xs text-muted">Agente da análise</dt>
                <dd className="mt-0.5 text-fg">{agentName}</dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-muted">Criado por</dt>
              <dd className="mt-0.5 text-fg">{r.created_by_name ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Atualizado em</dt>
              <dd className="mt-0.5 text-fg">{fmtDateTime(r.updated_at ?? r.created_at, tz)}</dd>
            </div>
          </dl>
          <p className="mt-4 border-t border-line pt-3 text-xs text-subtle">
            Para agendar, crie uma automação com a ação “Gerar relatório”
            {canAny(["automations.read", "automations.manage"]) && (
              <>
                {" "}em{" "}
                <Link href="/automacoes" className="text-accent underline-offset-4 hover:underline">
                  Automações
                </Link>
              </>
            )}
            .
          </p>
        </Card>
      </div>

      <Card title="Gerações" description="Últimas 30 gerações" bodyClassName="">
        <Table
          rows={sortedRuns}
          rowKey={(x) => x.id}
          empty={<EmptyState icon="clock" title="Nenhuma geração ainda" description={canManage ? "Use “Gerar agora” para criar a primeira." : undefined} />}
          columns={[
            {
              key: "status",
              header: "Status",
              render: (x) => (
                <Badge tone={reportRunTone(x.status)} dot>
                  {REPORT_RUN_STATUS_LABEL[x.status] ?? x.status}
                </Badge>
              ),
            },
            { key: "trigger", header: "Origem", render: (x) => <span className="text-xs text-muted">{REPORT_TRIGGER_LABEL[x.trigger] ?? x.trigger}</span> },
            { key: "created", header: "Criada em", render: (x) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(x.created_at, tz)}</span> },
            { key: "finished", header: "Concluída em", render: (x) => <span className="whitespace-nowrap text-xs text-muted">{x.finished_at ? fmtDateTime(x.finished_at, tz) : "—"}</span> },
            {
              key: "open",
              header: "",
              className: "text-right",
              render: (x) => (
                <Link href={`/relatorios/execucoes/${x.id}`} className="text-xs text-accent underline-offset-4 hover:underline">
                  Abrir
                </Link>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
