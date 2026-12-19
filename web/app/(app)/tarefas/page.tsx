"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select, Textarea } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, errorMessage, type Task, type TaskStatus } from "@/lib/api";
import { fmtDateTime, isActiveTaskStatus, statusTone, TASK_KIND_LABEL, TASK_STATUS_LABEL } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const STATUSES = Object.keys(TASK_STATUS_LABEL) as TaskStatus[];
const LIST_POLL_MS = 5000;

function resultText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function NewTaskForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (t: Task) => void }) {
  const { can } = useSession();
  const agents = useAsync(() => api.agents(), [], can("agents.read") || can("agents.manage"));
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [agentId, setAgentId] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !objective.trim()) {
      setErr("Informe o título e o objetivo.");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const t = await api.createTask({ title: title.trim(), objective: objective.trim(), ...(agentId ? { agent_id: agentId } : {}) });
      onCreated(t);
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  const activeAgents = (agents.data ?? []).filter((a) => a.is_active);

  return (
    <Card className="mb-4" title="Nova tarefa" description="Descreva o objetivo; o agente planeja e executa os passos em segundo plano.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Título">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Ex.: Relatório semanal de vendas" autoFocus />
        </Field>
        <Field label="Objetivo" hint="Seja específico sobre o resultado esperado. Ações sensíveis ainda passarão por aprovação.">
          <Textarea value={objective} onChange={(e) => setObjective(e.target.value)} rows={4} placeholder="O que o agente deve alcançar?" />
        </Field>
        {(agents.data || agents.loading) && (
          <Field label="Agente (opcional)" hint={agents.error ? `Não foi possível carregar os agentes: ${agents.error}` : undefined}>
            <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={agents.loading}>
              <option value="">{agents.loading ? "Carregando agentes…" : "Escolha automática"}</option>
              {activeAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · nível {a.autonomy_level}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <InlineError message={err} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Criar tarefa
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function TasksPage() {
  const { session, can } = useSession();
  const router = useRouter();
  const tz = session.tenant.timezone;
  const [status, setStatus] = useState<TaskStatus | "">("");
  const { data, error, loading, reload, setData } = useAsync(() => api.tasks(status || undefined), [status]);
  const agents = useAsync(() => api.agents(), [], can("agents.read"));
  const agentName = (id: string | null) => (id ? (agents.data?.find((a) => a.id === id)?.name ?? id.slice(0, 8)) : "—");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Quietly refresh the list while any visible task is still being processed by the worker.
  const hasActive = (data ?? []).some((t) => isActiveTaskStatus(t.status));
  useEffect(() => {
    if (!hasActive) return;
    let alive = true;
    const timer = setInterval(() => {
      api
        .tasks(status || undefined)
        .then((rows) => alive && setData(() => rows))
        .catch(() => {
          /* keep last data; explicit reload shows errors */
        });
    }, LIST_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [hasActive, status, setData]);

  async function act(task: Task, kind: "approve" | "cancel") {
    setBusy(`${task.id}:${kind}`);
    setActionError(null);
    try {
      if (kind === "approve") {
        const r = await api.approveTask(task.id);
        setData((prev) => prev?.map((t) => (t.id === task.id ? { ...t, status: r?.status ?? "pending" } : t)));
      } else {
        await api.cancelTask(task.id);
      }
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const canApprove = can("tasks.approve");
  const canCreate = can("tasks.create");

  return (
    <>
      <PageHeader
        title="Tarefas"
        description="Trabalho planejado e executado pelos agentes em segundo plano. Ações sensíveis aguardam aprovação humana."
        actions={
          <>
            <Select value={status} onChange={(e) => setStatus(e.target.value as TaskStatus | "")} className="w-48" aria-label="Filtrar por status">
              <option value="">Todos os status</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS_LABEL[s]}
                </option>
              ))}
            </Select>
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
            {canCreate && !creating && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Icon name="plus" className="h-3.5 w-3.5" />
                Nova tarefa
              </Button>
            )}
          </>
        }
      />
      {creating && <NewTaskForm onCancel={() => setCreating(false)} onCreated={(t) => router.push(`/tarefas/${t.id}`)} />}
      {actionError && (
        <div className="mb-4">
          <InlineError message={actionError} />
        </div>
      )}
      <Card bodyClassName="">
        {loading && !data ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (
          <Table
            rows={data ?? []}
            rowKey={(t) => t.id}
            empty={
              <EmptyState
                icon="check"
                title={status ? "Nenhuma tarefa com este status" : "Nenhuma tarefa registrada"}
                action={
                  canCreate && !creating && !status ? (
                    <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
                      Criar a primeira tarefa
                    </Button>
                  ) : undefined
                }
              />
            }
            columns={[
              {
                key: "title",
                header: "Tarefa",
                render: (t) => (
                  <div className="max-w-md">
                    <Link href={`/tarefas/${t.id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                      {t.title}
                    </Link>
                    {t.error && <div className="mt-0.5 line-clamp-2 text-xs text-red-400">{t.error}</div>}
                    {!t.error && t.result != null && <div className="mt-0.5 line-clamp-2 text-xs text-subtle">{resultText(t.result)}</div>}
                    {!t.error && t.result == null && t.objective && <div className="mt-0.5 line-clamp-1 text-xs text-subtle">{t.objective}</div>}
                  </div>
                ),
              },
              {
                key: "kind",
                header: "Tipo",
                render: (t) => (t.kind ? <Badge tone={t.kind === "objective" ? "brand" : "neutral"}>{TASK_KIND_LABEL[t.kind] ?? t.kind}</Badge> : <span className="text-subtle">—</span>),
              },
              { key: "status", header: "Status", render: (t) => <Badge tone={statusTone(t.status)} dot>{TASK_STATUS_LABEL[t.status] ?? t.status}</Badge> },
              {
                key: "attempts",
                header: "Tentativas",
                render: (t) =>
                  t.attempts != null ? (
                    <Badge tone={t.max_attempts != null && t.attempts >= t.max_attempts && t.status === "failed" ? "danger" : "neutral"}>
                      {t.attempts}
                      {t.max_attempts != null ? `/${t.max_attempts}` : ""}
                    </Badge>
                  ) : (
                    <span className="text-subtle">—</span>
                  ),
              },
              { key: "lvl", header: "Autonomia", render: (t) => <span className="whitespace-nowrap text-muted">Nível {t.autonomy_level}</span> },
              { key: "agent", header: "Agente", render: (t) => <span className="text-muted">{agentName(t.assigned_agent_id)}</span> },
              { key: "upd", header: "Atualizada", render: (t) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(t.updated_at, tz)}</span> },
              {
                key: "actions",
                header: "",
                className: "text-right",
                render: (t) => (
                  <div className="flex justify-end gap-1.5">
                    {t.status === "waiting_approval" && canApprove && (
                      <Button size="sm" variant="primary" loading={busy === `${t.id}:approve`} disabled={!!busy} onClick={() => act(t, "approve")}>
                        Aprovar
                      </Button>
                    )}
                    {t.status === "waiting_approval" && (canApprove || t.requested_by === session.user.id) && (
                      <Button size="sm" variant="danger" loading={busy === `${t.id}:cancel`} disabled={!!busy} onClick={() => act(t, "cancel")}>
                        Cancelar
                      </Button>
                    )}
                    <Link href={`/tarefas/${t.id}`} className="inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg">
                      Detalhes
                    </Link>
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
