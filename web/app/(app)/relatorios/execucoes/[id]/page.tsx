"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { SnapshotBadges } from "@/components/IndicatorCard";
import { Markdown } from "@/components/Markdown";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading, Spinner } from "@/components/States";
import { Table } from "@/components/Table";
import { api, downloadReportExport, errorMessage, type ReportRow } from "@/lib/api";
import { fmtDelta, fmtPct, fmtValue, goodTone, isActiveReportRun, REPORT_RUN_STATUS_LABEL, REPORT_TRIGGER_LABEL, reportRunTone } from "@/lib/bi";
import { fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const POLL_MS = 2000;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export default function ReportRunPage() {
  const params = useParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { session } = useSession();
  const tz = session.tenant.timezone;
  const { data, error, loading, reload, setData } = useAsync(() => api.reportRun(id), [id]);
  const [pollError, setPollError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<"md" | "csv" | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);

  const active = isActiveReportRun(data?.status);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      api
        .reportRun(id)
        .then((d) => {
          if (!alive) return;
          setData(() => d);
          setPollError(null);
        })
        .catch((e) => alive && setPollError(errorMessage(e)))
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

  async function download(format: "md" | "csv") {
    setDownloading(format);
    setDlError(null);
    try {
      await downloadReportExport(id, format);
    } catch (e) {
      setDlError(errorMessage(e));
    } finally {
      setDownloading(null);
    }
  }

  const back = (
    <Link href={data?.report_id ? `/relatorios/${data.report_id}` : "/relatorios"} className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      ← {data?.report_name ?? "Relatórios"}
    </Link>
  );

  if (!data) {
    return (
      <>
        {back}
        <PageHeader title="Relatório gerado" />
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : <EmptyState title="Geração não encontrada" />}</Card>
      </>
    );
  }

  const run = data;
  const rows = run.data ?? [];
  const done = run.status === "succeeded";

  return (
    <>
      {back}
      <PageHeader
        title={run.report_name ?? "Relatório"}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={reportRunTone(run.status)} dot>
              {REPORT_RUN_STATUS_LABEL[run.status] ?? run.status}
            </Badge>
            <span className="text-xs text-subtle">
              {REPORT_TRIGGER_LABEL[run.trigger] ?? run.trigger} · criado em {fmtDateTime(run.created_at, tz)}
              {run.finished_at ? ` · concluído em ${fmtDateTime(run.finished_at, tz)}` : ""}
            </span>
            {active && (
              <span className="inline-flex items-center gap-1.5 text-xs text-subtle">
                <Spinner className="h-3 w-3" /> Atualizando automaticamente
              </span>
            )}
          </span>
        }
        actions={
          done ? (
            <>
              <Button onClick={() => download("md")} loading={downloading === "md"} disabled={!!downloading}>
                Baixar .md
              </Button>
              <Button onClick={() => download("csv")} loading={downloading === "csv"} disabled={!!downloading}>
                Baixar .csv
              </Button>
            </>
          ) : undefined
        }
      />

      {(dlError || pollError || error) && (
        <div className="mb-4 space-y-2">
          <InlineError message={dlError ? `Falha no download: ${dlError}` : null} />
          {pollError && <InlineError message={`Falha ao atualizar: ${pollError}. Tentando novamente…`} />}
          {error && <InlineError message={`Falha ao atualizar: ${error}. Exibindo os últimos dados recebidos.`} />}
        </div>
      )}

      {run.status === "failed" && (
        <div className="mb-4 flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400" role="alert">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <span className="font-medium">A geração falhou.</span> {run.error || "O servidor não informou o motivo."}
          </span>
        </div>
      )}

      {active ? (
        <Card>
          <Loading label={run.status === "pending" ? "Na fila: aguardando o worker…" : "Gerando relatório: coletando os indicadores…"} />
        </Card>
      ) : (
        <>
          <Card title="Dados" description="Valores coletados das integrações no momento da geração" bodyClassName="" className="mb-4">
            {rows.length === 0 ? (
              run.content_md ? (
                <div className="p-4">
                  <Markdown text={run.content_md} />
                </div>
              ) : (
                <EmptyState icon="chart" title="Sem dados nesta geração" />
              )
            ) : (
              <Table<ReportRow>
                rows={rows}
                rowKey={(r) => r.indicator_id}
                columns={[
                  {
                    key: "name",
                    header: "Indicador",
                    render: (r) => (
                      <div className="min-w-0">
                        <Link href={`/relatorios/indicadores/${r.indicator_id}`} className="text-fg underline-offset-4 hover:underline">
                          {r.name}
                        </Link>
                        <div className="mt-1 flex flex-wrap gap-1">
                          <SnapshotBadges stale={r.stale} fictitious={r.fictitious} alert={r.alert} />
                        </div>
                        {r.error && (
                          <p className="mt-1 max-w-xs text-xs text-red-400" role="alert">
                            Erro: {r.error}
                          </p>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: "value",
                    header: "Valor",
                    className: "text-right",
                    render: (r) => <span className={`whitespace-nowrap font-medium tabular-nums ${r.stale ? "text-muted" : "text-fg"}`}>{fmtValue(r.value, r.unit)}</span>,
                  },
                  {
                    key: "prev",
                    header: "Anterior",
                    className: "text-right",
                    render: (r) => <span className="whitespace-nowrap tabular-nums text-muted">{num(r.previous) ? fmtValue(r.previous, r.unit) : "sem histórico"}</span>,
                  },
                  {
                    key: "delta",
                    header: "Variação",
                    className: "text-right",
                    render: (r) =>
                      num(r.delta) ? (
                        <span className={`whitespace-nowrap tabular-nums ${goodTone(r.good)}`}>
                          {fmtDelta(r.delta, r.unit)}
                          {num(r.delta_pct) && <span className="ml-1 text-xs">({fmtPct(r.delta_pct)})</span>}
                        </span>
                      ) : (
                        <span className="text-xs text-subtle">—</span>
                      ),
                  },
                  {
                    key: "src",
                    header: "Fonte e horário",
                    render: (r) => (
                      <div className="text-xs text-subtle">
                        <div className="max-w-[16rem] truncate" title={r.source ?? undefined}>
                          {r.source || "—"}
                          {r.period ? ` · ${r.period}` : ""}
                        </div>
                        <div className={r.stale ? "font-medium text-amber-400" : ""}>{r.captured_at ? fmtDateTime(r.captured_at, tz) : "—"}</div>
                      </div>
                    ),
                  },
                ]}
              />
            )}
          </Card>

          {run.analysis_md && (
            <Card title="Análise (gerada por IA)" description="Interpretação automática dos dados acima">
              <p className="mb-3 flex items-start gap-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-xs text-muted" role="note">
                <Icon name="sparkle" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Esta análise apenas interpreta os dados da tabela acima. Ela não traz números novos; confira sempre a fonte e o horário de cada valor.
              </p>
              <Markdown text={run.analysis_md} />
            </Card>
          )}
        </>
      )}
    </>
  );
}
