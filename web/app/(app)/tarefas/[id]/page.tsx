"use client";

import { Markdown } from "@/components/Markdown";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading, Spinner } from "@/components/States";
import { api, errorMessage, type TaskDetail, type TaskStep } from "@/lib/api";
import {
  compactJson,
  fmtDateTime,
  fmtTime,
  isActiveTaskStatus,
  statusTone,
  STEP_STATUS_LABEL,
  TASK_KIND_LABEL,
  TASK_STATUS_LABEL,
  type Tone,
} from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const POLL_MS = 2000;

const DOT: Record<Tone, string> = {
  neutral: "bg-surface-3 border-line-strong",
  brand: "bg-brand border-transparent",
  success: "bg-emerald-500 border-emerald-400/40",
  warning: "bg-amber-500 border-amber-400/40",
  danger: "bg-red-500 border-red-400/40",
  info: "bg-sky-500 border-sky-400/40",
};

function stepTone(s: TaskStep["status"]): Tone {
  if (s === "approved") return "success";
  return statusTone(s);
}

function prettyResult(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-surface-2 p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 text-sm text-fg">{children}</dd>
    </div>
  );
}

export default function TaskDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const { data, error, loading, reload, setData } = useAsync(() => api.task(id), [id]);
  const agents = useAsync(() => api.agents(), [], can("agents.read"));
  const [busy, setBusy] = useState<"approve" | "cancel" | "retry" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  // Poll every 2 s while the worker may still change the task; stops on terminal/waiting states and on unmount.
  const active = isActiveTaskStatus(data?.status);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      api
        .task(id)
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

  async function act(kind: "approve" | "cancel" | "retry") {
    if (!data) return;
    setBusy(kind);
    setActionError(null);
    try {
      if (kind === "approve") {
        const r = await api.approveTask(data.id);
        // Queued for the worker: switching to `pending` starts polling until it finishes.
        setData((prev) => (prev ? { ...prev, status: r?.status ?? "pending" } : prev));
      } else if (kind === "retry") {
        const r = await api.retryTask(data.id);
        setData((prev) => (prev ? { ...prev, status: r?.status ?? "pending", error: null } : prev));
      } else {
        await api.cancelTask(data.id);
        const fresh = await api.task(data.id);
        setData(() => fresh);
      }
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const back = (
    <Link href="/tarefas" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      ← Tarefas
    </Link>
  );

  if (!data) {
    return (
      <>
        {back}
        <PageHeader title="Tarefa" />
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : <EmptyState title="Tarefa não encontrada" />}</Card>
      </>
    );
  }

  const t: TaskDetail = data;
  const mine = t.requested_by === session.user.id;
  const canApprove = can("tasks.approve");
  const showApprove = t.status === "waiting_approval" && canApprove;
  const showCancel = ["pending", "planning", "running", "waiting_approval"].includes(t.status) && (canApprove || mine);
  const showRetry = t.status === "failed" && (canApprove || mine);
  const agentName = t.assigned_agent_id ? (agents.data?.find((a) => a.id === t.assigned_agent_id)?.name ?? t.assigned_agent_id.slice(0, 8)) : "—";
  const steps = [...(t.steps ?? [])].sort((a, b) => a.no - b.no);
  const events = [...(t.events ?? [])].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const resultStr = prettyResult(t.result);

  return (
    <>
      {back}
      <PageHeader
        title={t.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(t.status)} dot>
              {TASK_STATUS_LABEL[t.status] ?? t.status}
            </Badge>
            {t.kind && <Badge tone={t.kind === "objective" ? "brand" : "neutral"}>{TASK_KIND_LABEL[t.kind] ?? t.kind}</Badge>}
            {active && (
              <span className="inline-flex items-center gap-1.5 text-xs text-subtle">
                <Spinner className="h-3 w-3" /> Atualizando automaticamente
              </span>
            )}
          </span>
        }
        actions={
          <>
            {showApprove && (
              <Button variant="primary" loading={busy === "approve"} disabled={!!busy} onClick={() => act("approve")}>
                Aprovar
              </Button>
            )}
            {showRetry && (
              <Button loading={busy === "retry"} disabled={!!busy} onClick={() => act("retry")}>
                <Icon name="refresh" className="h-3.5 w-3.5" />
                Tentar novamente
              </Button>
            )}
            {showCancel && (
              <Button variant="danger" loading={busy === "cancel"} disabled={!!busy} onClick={() => act("cancel")}>
                Cancelar
              </Button>
            )}
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      />

      {(actionError || pollError) && (
        <div className="mb-4 space-y-2">
          <InlineError message={actionError} />
          {pollError && <InlineError message={`Falha ao atualizar: ${pollError}. Tentando novamente…`} />}
        </div>
      )}
      {error && (
        <div className="mb-4">
          <InlineError message={`Falha ao atualizar: ${error}. Exibindo os últimos dados recebidos.`} />
        </div>
      )}

      <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Meta label="Agente">{agentName}</Meta>
        <Meta label="Autonomia">Nível {t.autonomy_level}</Meta>
        <Meta label="Tentativas">
          {t.attempts ?? "—"}
          {t.max_attempts != null ? ` de ${t.max_attempts}` : ""}
        </Meta>
        <Meta label="Passo atual">{t.current_step ?? "—"}</Meta>
        <Meta label="Criada">{fmtDateTime(t.created_at, tz)}</Meta>
        <Meta label={t.run_after ? "Próxima execução" : "Atualizada"}>{fmtDateTime(t.run_after ?? t.updated_at, tz)}</Meta>
      </dl>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          {t.objective && (
            <Card title="Objetivo">
              <p className="whitespace-pre-wrap text-sm text-fg">{t.objective}</p>
            </Card>
          )}

          {(t.error || resultStr) && (
            <Card title={t.error ? "Erro" : "Resultado"}>
              {t.error ? (
                <p className="whitespace-pre-wrap rounded-md border border-red-500/25 bg-red-500/5 px-3 py-2 text-sm text-red-400">{t.error}</p>
              ) : summaryText(t.result) ? (
                <div className="text-sm text-fg">
                  <Markdown text={summaryText(t.result) as string} />
                </div>
              ) : (
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm text-fg">{resultStr}</pre>
              )}
              {t.error && resultStr && (
                <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-muted">{resultStr}</pre>
              )}
            </Card>
          )}

          <Card title="Passos" description={steps.length ? `${steps.length} passo(s) executado(s)` : undefined}>
            {steps.length === 0 ? (
              <EmptyState
                icon="list"
                title={active ? "Aguardando o worker" : "Nenhum passo registrado"}
                description={active ? "Os passos aparecem aqui conforme o agente executa a tarefa." : undefined}
              />
            ) : (
              <ol className="relative">
                {steps.map((s, i) => {
                  const tone = stepTone(s.status);
                  const input = compactJson(s.input);
                  return (
                    <li key={`${s.no}-${i}`} className="relative pb-5 pl-7 last:pb-0">
                      {i < steps.length - 1 && <span className="absolute left-[7px] top-4 h-full w-px bg-line" aria-hidden="true" />}
                      <span className={`absolute left-0 top-1 h-[15px] w-[15px] rounded-full border-2 ${DOT[tone]}`} aria-hidden="true" />
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs tabular-nums text-subtle">#{s.no}</span>
                        <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg">{s.tool}</code>
                        <Badge tone={tone} dot>
                          {STEP_STATUS_LABEL[s.status] ?? s.status}
                        </Badge>
                        <span className="ml-auto text-xs text-subtle" title={fmtDateTime(s.at, tz)}>
                          {fmtTime(s.at, tz)}
                        </span>
                      </div>
                      {input && input !== "{}" && (
                        <code className="mt-1.5 block max-h-24 overflow-auto break-all rounded border border-line bg-surface-2 px-2 py-1 font-mono text-[11px] text-muted">
                          {input}
                        </code>
                      )}
                      {s.summary && <p className="mt-1.5 whitespace-pre-wrap text-sm text-fg">{s.summary}</p>}
                      {s.source && <p className="mt-1 break-all text-xs text-subtle">Fonte: {s.source}</p>}
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
        </div>

        <Card title="Histórico" description="Transições de status">
          {events.length === 0 ? (
            <p className="text-sm text-subtle">Nenhum evento registrado.</p>
          ) : (
            <ol className="space-y-3">
              {events.map((ev, i) => (
                <li key={i} className="border-l border-line pl-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {ev.from_status && (
                      <>
                        <span className="text-muted">{TASK_STATUS_LABEL[ev.from_status] ?? ev.from_status}</span>
                        <span className="text-subtle">→</span>
                      </>
                    )}
                    <Badge tone={statusTone(ev.to_status)}>{TASK_STATUS_LABEL[ev.to_status] ?? ev.to_status}</Badge>
                  </div>
                  <div className="mt-1 text-xs text-subtle">
                    {fmtDateTime(ev.at, tz)}
                    {ev.actor ? ` · ${ev.actor}` : ""}
                  </div>
                  {ev.note && <p className="mt-1 whitespace-pre-wrap text-xs text-muted">{ev.note}</p>}
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </>
  );
}

function summaryText(result: unknown): string | null {
  if (result && typeof result === "object" && "summary" in result) {
    const v = (result as { summary?: unknown }).summary;
    return typeof v === "string" && v.trim() ? v : null;
  }
  return null;
}
