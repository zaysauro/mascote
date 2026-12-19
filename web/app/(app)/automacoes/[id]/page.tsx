"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading, Spinner } from "@/components/States";
import { Table } from "@/components/Table";
import { Toggle } from "@/components/Toggle";
import { WebhookTokenBox } from "@/components/WebhookTokenBox";
import { api, errorMessage, type AutomationDetail } from "@/lib/api";
import {
  AUTOMATION_STATUS_LABEL,
  automationStatusTone,
  CHANNEL_LABEL,
  describeCondition,
  describeTrigger,
  isActiveRunStatus,
  PRIORITY_LABEL,
  priorityTone,
  ROLE_LABEL,
  RUN_STATUS_LABEL,
  runNotificationsCount,
  runStatusTone,
  TRIGGER_KIND_LABEL,
} from "@/lib/automations";
import { fmtDateTime } from "@/lib/format";
import { useAsync, useDepartmentNames } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const POLL_MS = 5000;

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-surface-2 p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 text-sm text-fg">{children}</dd>
    </div>
  );
}

function EditCard({ a, onSaved, onCancel }: { a: AutomationDetail; onSaved: (patch: Partial<AutomationDetail>) => void; onCancel: () => void }) {
  const [name, setName] = useState(a.name);
  const [description, setDescription] = useState(a.description ?? "");
  const [minInterval, setMinInterval] = useState(a.min_interval_minutes != null ? String(a.min_interval_minutes) : "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErr("Informe o nome.");
    let interval: number | undefined;
    if (minInterval.trim()) {
      interval = Number(minInterval);
      if (!Number.isInteger(interval) || interval < 0) return setErr("O intervalo mínimo deve ser um número inteiro de minutos.");
    } else interval = 0;
    setSaving(true);
    setErr(null);
    try {
      const body = { name: name.trim(), description: description.trim(), min_interval_minutes: interval };
      const updated = await api.updateAutomation(a.id, body);
      onSaved(updated && typeof updated === "object" ? updated : body);
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  return (
    <Card className="mb-4" title="Editar automação" description="Alterar apenas nome, descrição e intervalo não reinicia a aprovação.">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
        </Field>
        <Field label="Intervalo mínimo (minutos)" hint="0 ou vazio = sem limite.">
          <Input type="number" min={0} step={1} value={minInterval} onChange={(e) => setMinInterval(e.target.value)} />
        </Field>
        <Field label="Descrição" className="sm:col-span-2">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </Field>
        <div className="space-y-2 sm:col-span-2">
          <InlineError message={err} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" loading={saving}>
              Salvar
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}

export default function AutomationDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { session, can, canAny } = useSession();
  const tz = session.tenant.timezone;
  const canManage = can("automations.manage");
  const canApprove = can("tasks.approve");
  const { data, error, loading, reload, setData } = useAsync(() => api.automation(id), [id]);
  const meta = useAsync(() => api.automationsMeta());
  const agents = useAsync(() => api.agents(), [], can("agents.read") || can("agents.manage"));
  const depts = useDepartmentNames((data?.action?.type === "notify" || data?.action?.type === "report") && !!data.action.recipients?.department_id);
  const reportId = data?.action?.type === "report" ? data.action.report_id : "";
  const report = useAsync(() => api.report(reportId), [reportId], !!reportId && canAny(["reports.read", "reports.manage"]));
  const [busy, setBusy] = useState<"toggle" | "run" | "approve" | "rotate" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  const runs = data?.runs ?? [];
  const active = runs.some((r) => isActiveRunStatus(r.status));

  // Poll every 5 s while any run is still pending/running; stops on unmount or when all runs settle.
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      api
        .automation(id)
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

  async function refresh() {
    const fresh = await api.automation(id);
    setData(() => fresh);
  }

  async function act(kind: "toggle" | "run" | "approve" | "rotate") {
    if (!data) return;
    setBusy(kind);
    setActionError(null);
    setNotice(null);
    try {
      if (kind === "toggle") {
        const updated = await api.updateAutomation(data.id, { enabled: !data.enabled });
        setData((prev) => (prev ? { ...prev, ...(updated ?? {}), enabled: updated?.enabled ?? !prev.enabled, runs: prev.runs } : prev));
      } else if (kind === "run") {
        await api.runAutomation(data.id);
        setNotice("Execução manual enfileirada. O histórico atualiza automaticamente.");
        await refresh();
      } else if (kind === "approve") {
        const updated = await api.approveAutomation(data.id, data.updated_at ?? "");
        setData((prev) => (prev ? { ...prev, ...(updated ?? {}), runs: prev.runs } : prev));
        setNotice("Automação aprovada.");
      } else {
        const r = await api.rotateWebhookToken(data.id);
        setConfirmRotate(false);
        if (r?.webhook_token) setToken(r.webhook_token);
      }
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const back = (
    <Link href="/automacoes" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      ← Automações
    </Link>
  );

  if (!data) {
    return (
      <>
        {back}
        <PageHeader title="Automação" />
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : <EmptyState title="Automação não encontrada" />}</Card>
      </>
    );
  }

  const a = data;
  const eventLabel = (type: string) => meta.data?.event_types?.find((e) => e.type === type)?.label ?? type;
  const agentName = (aid: string | null | undefined) => (aid ? (agents.data?.find((x) => x.id === aid)?.name ?? aid.slice(0, 8)) : "Escolha automática");
  const conditions = a.conditions ?? [];
  const sortedRuns = [...runs].sort((x, y) => new Date(y.started_at ?? y.scheduled_for ?? 0).getTime() - new Date(x.started_at ?? x.scheduled_for ?? 0).getTime());

  return (
    <>
      {back}
      <PageHeader
        title={a.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={automationStatusTone(a.status)} dot>
              {AUTOMATION_STATUS_LABEL[a.status] ?? a.status}
            </Badge>
            {a.requires_approval && <Badge tone="warning">Requer aprovação</Badge>}
            {active && (
              <span className="inline-flex items-center gap-1.5 text-xs text-subtle">
                <Spinner className="h-3 w-3" /> Atualizando automaticamente
              </span>
            )}
          </span>
        }
        actions={
          <>
            {canManage && (
              <span className="flex items-center gap-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-xs text-muted">
                {a.enabled ? "Ativada" : "Desativada"}
                <Toggle checked={a.enabled} onChange={() => act("toggle")} disabled={!!busy} label={a.enabled ? "Desativar automação" : "Ativar automação"} />
              </span>
            )}
            {a.status === "pending_approval" && canApprove && (
              <Button variant="primary" loading={busy === "approve"} disabled={!!busy} onClick={() => act("approve")}>
                Aprovar
              </Button>
            )}
            {canManage && (
              <Button loading={busy === "run"} disabled={!!busy} onClick={() => act("run")}>
                <Icon name="zap" className="h-3.5 w-3.5" />
                Executar agora
              </Button>
            )}
            {canManage && !editing && (
              <Button variant="ghost" onClick={() => setEditing(true)}>
                Editar
              </Button>
            )}
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      />

      {(actionError || pollError || notice || error) && (
        <div className="mb-4 space-y-2">
          <InlineError message={actionError} />
          <InlineSuccess message={notice} />
          {pollError && <InlineError message={`Falha ao atualizar: ${pollError}. Tentando novamente…`} />}
          {error && <InlineError message={`Falha ao atualizar: ${error}. Exibindo os últimos dados recebidos.`} />}
        </div>
      )}

      {a.status === "pending_approval" && (
        <p className="mb-4 rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-sm text-amber-400">
          Esta automação envia mensagens externas e só executa após aprovação de alguém com permissão para aprovar tarefas.
          {!canApprove && " Você não tem essa permissão."}
        </p>
      )}
      {a.paused_reason && (
        <p className="mb-4 rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-muted">
          <span className="font-medium text-fg">Pausada:</span> {a.paused_reason}
        </p>
      )}

      {token && <WebhookTokenBox automationId={a.id} token={token} onClose={() => setToken(null)} />}

      {editing && (
        <EditCard
          a={a}
          onCancel={() => setEditing(false)}
          onSaved={(patch) => {
            setData((prev) => (prev ? { ...prev, ...patch, runs: prev.runs } : prev));
            setEditing(false);
            setNotice("Alterações salvas.");
          }}
        />
      )}

      <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Meta label="Próxima execução">{a.next_run_at ? fmtDateTime(a.next_run_at, tz) : "—"}</Meta>
        <Meta label="Última execução">{a.last_run_at ? fmtDateTime(a.last_run_at, tz) : "Nunca"}</Meta>
        <Meta label="Último status">
          {a.last_status ? (
            <Badge tone={runStatusTone(a.last_status)} dot>
              {RUN_STATUS_LABEL[a.last_status] ?? a.last_status}
            </Badge>
          ) : (
            "—"
          )}
        </Meta>
        <Meta label="Intervalo mínimo">{a.min_interval_minutes ? `${a.min_interval_minutes} min` : "Sem limite"}</Meta>
        <Meta label="Criada por">{a.created_by_name ?? "—"}</Meta>
        <Meta label="Aprovada por">{a.approved_by_name ? `${a.approved_by_name}${a.approved_at ? ` · ${fmtDateTime(a.approved_at, tz)}` : ""}` : a.requires_approval ? "Pendente" : "Não requer"}</Meta>
      </dl>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card title="Gatilho e condições">
          {a.description && <p className="mb-3 text-sm text-muted">{a.description}</p>}
          <div className="text-sm text-fg">{describeTrigger(a.trigger, eventLabel, tz)}</div>
          {a.trigger?.type === "schedule" && <code className="mt-1 inline-block rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-muted">{a.trigger.cron}</code>}
          <div className="mt-4 text-xs font-medium text-muted">Condições</div>
          {conditions.length === 0 ? (
            <p className="mt-1 text-sm text-subtle">Nenhuma — executa sempre que o gatilho dispara.</p>
          ) : (
            <ul className="mt-1.5 space-y-1">
              {conditions.map((c, i) => (
                <li key={i}>
                  <code className="break-all rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg">{describeCondition(c)}</code>
                </li>
              ))}
            </ul>
          )}
          {a.trigger?.type === "webhook" && canManage && (
            <div className="mt-4 border-t border-line pt-4">
              <div className="text-xs font-medium text-muted">Webhook</div>
              <p className="mt-1 text-sm text-muted">
                <code className="font-mono text-xs text-fg">POST /api/hooks/{a.id}</code> com cabeçalho <code className="font-mono text-xs text-fg">X-Mascote-Hook-Token</code>.
              </p>
              {confirmRotate ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-amber-400">O token atual deixará de funcionar imediatamente.</span>
                  <Button size="sm" variant="danger" loading={busy === "rotate"} disabled={!!busy} onClick={() => act("rotate")}>
                    Confirmar novo token
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmRotate(false)} disabled={!!busy}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <Button size="sm" className="mt-2" onClick={() => setConfirmRotate(true)} disabled={!!busy}>
                  Gerar novo token
                </Button>
              )}
            </div>
          )}
        </Card>

        <Card title="Ação">
          {a.action?.type === "task" ? (
            <div className="space-y-2 text-sm">
              <div className="text-fg">Criar tarefa (objetivo)</div>
              <p className="whitespace-pre-wrap rounded-md border border-line bg-surface-2 px-3 py-2 text-muted">{a.action.objective}</p>
              <div className="text-xs text-subtle">Agente: {agentName(a.action.agent_id)}</div>
            </div>
          ) : a.action?.type === "notify" ? (
            <div className="space-y-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-fg">Notificar via {CHANNEL_LABEL[a.action.channel] ?? a.action.channel}</span>
                <Badge tone={priorityTone(a.action.priority)}>{PRIORITY_LABEL[a.action.priority] ?? a.action.priority}</Badge>
              </div>
              <div className="rounded-md border border-line bg-surface-2 px-3 py-2">
                <div className="font-medium text-fg">{a.action.title}</div>
                <p className="mt-1 whitespace-pre-wrap text-muted">{a.action.message}</p>
              </div>
              <div className="text-xs text-subtle">
                Destinatários:{" "}
                {a.action.recipients?.user_ids?.length
                  ? `${a.action.recipients.user_ids.length} usuário(s)`
                  : a.action.recipients?.department_id
                    ? `Departamento ${depts.name(a.action.recipients.department_id)}`
                    : a.action.recipients?.role
                      ? `Perfil ${ROLE_LABEL[a.action.recipients.role] ?? a.action.recipients.role}`
                      : "—"}
              </div>
            </div>
          ) : a.action?.type === "report" ? (
            <div className="space-y-2 text-sm">
              <div className="text-fg">Gerar relatório e notificar via {CHANNEL_LABEL[a.action.channel] ?? a.action.channel}</div>
              <div className="rounded-md border border-line bg-surface-2 px-3 py-2">
                {report.data ? (
                  <Link href={`/relatorios/${a.action.report_id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                    {report.data.name}
                  </Link>
                ) : (
                  <span className="text-muted">
                    {report.loading ? "Carregando relatório…" : report.error ? `Relatório ${a.action.report_id.slice(0, 8)} (${report.error})` : `Relatório ${a.action.report_id.slice(0, 8)}`}
                  </span>
                )}
                <p className="mt-1 text-xs text-subtle">Os destinatários recebem um link para o relatório gerado.</p>
              </div>
              <div className="text-xs text-subtle">
                Destinatários:{" "}
                {a.action.recipients?.user_ids?.length
                  ? `${a.action.recipients.user_ids.length} usuário(s)`
                  : a.action.recipients?.department_id
                    ? `Departamento ${depts.name(a.action.recipients.department_id)}`
                    : a.action.recipients?.role
                      ? `Perfil ${ROLE_LABEL[a.action.recipients.role] ?? a.action.recipients.role}`
                      : "—"}
              </div>
            </div>
          ) : (
            <p className="text-sm text-subtle">—</p>
          )}
        </Card>
      </div>

      <Card title="Execuções" description="Últimas 50 execuções" bodyClassName="">
        <Table
          rows={sortedRuns}
          rowKey={(r) => r.id}
          empty={<EmptyState icon="clock" title="Nenhuma execução ainda" description={canManage ? "Use “Executar agora” para testar." : undefined} />}
          columns={[
            {
              key: "status",
              header: "Status",
              render: (r) => (
                <Badge tone={runStatusTone(r.status)} dot>
                  {RUN_STATUS_LABEL[r.status] ?? r.status}
                </Badge>
              ),
            },
            { key: "kind", header: "Origem", render: (r) => <span className="text-xs text-muted">{TRIGGER_KIND_LABEL[r.trigger_kind] ?? r.trigger_kind}</span> },
            { key: "reason", header: "Motivo", render: (r) => <span className="line-clamp-3 max-w-xs text-xs text-muted">{r.reason || "—"}</span> },
            {
              key: "task",
              header: "Tarefa",
              render: (r) =>
                r.task_id ? (
                  <Link href={`/tarefas/${r.task_id}`} className="text-xs text-accent underline-offset-4 hover:underline">
                    Ver tarefa
                  </Link>
                ) : (
                  <span className="text-xs text-subtle">—</span>
                ),
            },
            {
              key: "notif",
              header: "Notificações",
              render: (r) => {
                const n = runNotificationsCount(r.notifications);
                return <span className="text-xs tabular-nums text-muted">{n ?? "—"}</span>;
              },
            },
            { key: "att", header: "Tentativas", render: (r) => <span className="text-xs tabular-nums text-muted">{r.attempts ?? "—"}</span> },
            {
              key: "times",
              header: "Horários",
              render: (r) => (
                <div className="whitespace-nowrap text-xs text-subtle">
                  {r.scheduled_for && <div>Agendada: {fmtDateTime(r.scheduled_for, tz)}</div>}
                  {r.started_at && <div>Início: {fmtDateTime(r.started_at, tz)}</div>}
                  {r.finished_at && <div>Fim: {fmtDateTime(r.finished_at, tz)}</div>}
                  {!r.scheduled_for && !r.started_at && !r.finished_at && "—"}
                </div>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
