"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type KeyboardEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { IndicatorCard } from "@/components/IndicatorCard";
import { IndicatorForm } from "@/components/IndicatorForm";
import { PageHeader } from "@/components/PageHeader";
import { ReportForm } from "@/components/ReportForm";
import { ErrorState, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api } from "@/lib/api";
import { REPORT_RUN_STATUS_LABEL, reportRunTone } from "@/lib/bi";
import { fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

type Tab = "indicadores" | "relatorios";
const TABS: { id: Tab; label: string }[] = [
  { id: "indicadores", label: "Indicadores" },
  { id: "relatorios", label: "Relatórios" },
];

export default function RelatoriosPage() {
  const { session, can } = useSession();
  const router = useRouter();
  const tz = session.tenant.timezone;
  const canManage = can("reports.manage");
  const [tab, setTab] = useState<Tab>("indicadores");
  const [creating, setCreating] = useState<Tab | null>(null);
  const indicators = useAsync(() => api.indicators());
  const reports = useAsync(() => api.reports(), [], tab === "relatorios");

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    setTab(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  const current = tab === "indicadores" ? indicators : reports;
  const inds = indicators.data ?? [];
  const staleCount = inds.filter((i) => i.latest?.stale).length;
  const alertCount = inds.filter((i) => i.latest?.alert).length;

  return (
    <>
      <PageHeader
        title="Relatórios"
        description="Indicadores coletados das integrações, com fonte e horário de cada número, e relatórios gerados a partir deles."
        actions={
          <>
            <Button onClick={current.reload} loading={current.loading} aria-label="Recarregar lista">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
            {canManage && creating !== tab && (
              <Button variant="primary" onClick={() => setCreating(tab)}>
                <Icon name="plus" className="h-3.5 w-3.5" />
                {tab === "indicadores" ? "Novo indicador" : "Novo relatório"}
              </Button>
            )}
          </>
        }
      />

      <div role="tablist" aria-label="Seções de relatórios" className="mb-4 flex gap-1 border-b border-line">
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={onTabKey}
            className={`-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${
              tab === t.id ? "border-brand font-medium text-fg" : "border-transparent text-muted hover:text-fg"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "indicadores" && (
        <div role="tabpanel" id="panel-indicadores" aria-labelledby="tab-indicadores">
          {creating === "indicadores" && canManage && (
            <IndicatorForm
              onCancel={() => setCreating(null)}
              onCreated={(i) => {
                setCreating(null);
                indicators.setData((prev) => [i, ...(prev ?? []).filter((x) => x.id !== i.id)]);
              }}
            />
          )}

          {indicators.data && inds.length > 0 && (staleCount > 0 || alertCount > 0) && (
            <div className="mb-4 flex flex-wrap gap-2 text-xs">
              {staleCount > 0 && <Badge tone="warning" dot>{staleCount} desatualizado(s)</Badge>}
              {alertCount > 0 && <Badge tone="danger" dot>{alertCount} em alerta</Badge>}
            </div>
          )}

          {!indicators.data ? (
            <Card>{indicators.error ? <ErrorState message={indicators.error} onRetry={indicators.reload} /> : <Loading />}</Card>
          ) : inds.length === 0 ? (
            <Card>
              <EmptyState
                icon="chart"
                title="Nenhum indicador ainda"
                description={canManage ? "Crie um indicador a partir de uma capacidade de leitura de uma integração." : "Nenhum indicador disponível para o seu departamento."}
                action={
                  canManage && creating !== "indicadores" ? (
                    <Button variant="primary" onClick={() => setCreating("indicadores")}>
                      Novo indicador
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          ) : (
            <>
              {indicators.error && (
                <p className="mb-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                  Falha ao atualizar: {indicators.error}. Exibindo os últimos dados recebidos.
                </p>
              )}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {inds.map((ind) => (
                  <IndicatorCard
                    key={ind.id}
                    ind={ind}
                    tz={tz}
                    canManage={canManage}
                    onUpdated={(u) => indicators.setData((prev) => (prev ?? []).map((x) => (x.id === u.id ? { ...x, ...u } : x)))}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {tab === "relatorios" && (
        <div role="tabpanel" id="panel-relatorios" aria-labelledby="tab-relatorios">
          {creating === "relatorios" && canManage && (
            <ReportForm indicators={indicators} onCancel={() => setCreating(null)} onCreated={(r) => router.push(`/relatorios/${r.id}`)} />
          )}
          <Card bodyClassName="">
            {!reports.data ? (
              reports.error ? (
                <ErrorState message={reports.error} onRetry={reports.reload} />
              ) : (
                <Loading />
              )
            ) : (
              <Table
                rows={reports.data}
                rowKey={(r) => r.id}
                empty={
                  <EmptyState
                    icon="list"
                    title="Nenhum relatório ainda"
                    description={canManage ? "Monte um relatório com os indicadores que deseja acompanhar." : "Nenhum relatório disponível para o seu departamento."}
                  />
                }
                columns={[
                  {
                    key: "name",
                    header: "Relatório",
                    render: (r) => (
                      <div className="min-w-0">
                        <Link href={`/relatorios/${r.id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                          {r.name}
                        </Link>
                        {r.description && <div className="line-clamp-1 text-xs text-subtle">{r.description}</div>}
                      </div>
                    ),
                  },
                  { key: "inds", header: "Indicadores", render: (r) => <span className="tabular-nums text-muted">{r.indicator_ids?.length ?? 0}</span> },
                  {
                    key: "analysis",
                    header: "Análise IA",
                    render: (r) => <span className="text-xs text-muted">{r.include_analysis ? "Sim" : "Não"}</span>,
                  },
                  {
                    key: "last",
                    header: "Última geração",
                    render: (r) =>
                      r.last_run ? (
                        <Link href={`/relatorios/execucoes/${r.last_run.id}`} className="inline-flex items-center gap-2 text-xs">
                          <Badge tone={reportRunTone(r.last_run.status)} dot>
                            {REPORT_RUN_STATUS_LABEL[r.last_run.status] ?? r.last_run.status}
                          </Badge>
                          <span className="text-subtle">{fmtDateTime(r.last_run.created_at, tz)}</span>
                        </Link>
                      ) : (
                        <span className="text-xs text-subtle">Nunca gerado</span>
                      ),
                  },
                  { key: "by", header: "Criado por", render: (r) => <span className="text-xs text-muted">{r.created_by_name ?? "—"}</span> },
                ]}
              />
            )}
          </Card>
          <p className="mt-3 text-xs text-subtle">
            Agendamento: relatórios periódicos são configurados em Automações, com a ação “Gerar relatório”.
          </p>
        </div>
      )}
    </>
  );
}
