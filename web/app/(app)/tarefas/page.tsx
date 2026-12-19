"use client";

import { useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, errorMessage, type Task, type TaskStatus } from "@/lib/api";
import { fmtDateTime, statusTone, TASK_STATUS_LABEL } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const STATUSES = Object.keys(TASK_STATUS_LABEL) as TaskStatus[];

function resultText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export default function TasksPage() {
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const [status, setStatus] = useState<TaskStatus | "">("");
  const { data, error, loading, reload, setData } = useAsync(() => api.tasks(status || undefined), [status]);
  const agents = useAsync(() => api.agents(), [], can("agents.read"));
  const agentName = (id: string | null) => (id ? (agents.data?.find((a) => a.id === id)?.name ?? id.slice(0, 8)) : "—");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function act(task: Task, kind: "approve" | "cancel") {
    setBusy(`${task.id}:${kind}`);
    setActionError(null);
    try {
      const updated = kind === "approve" ? await api.approveTask(task.id) : await api.cancelTask(task.id);
      if (updated && typeof updated === "object" && "id" in updated) {
        setData((prev) => prev?.map((t) => (t.id === task.id ? { ...t, ...updated } : t)));
      }
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const canApprove = can("tasks.approve");

  return (
    <>
      <PageHeader
        title="Tarefas"
        description="Trabalho planejado e executado pelos agentes. Ações sensíveis aguardam aprovação humana."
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
          </>
        }
      />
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
            empty={<EmptyState icon="check" title={status ? "Nenhuma tarefa com este status" : "Nenhuma tarefa registrada"} />}
            columns={[
              {
                key: "title",
                header: "Tarefa",
                render: (t) => (
                  <div className="max-w-md">
                    <div className="font-medium">{t.title}</div>
                    {t.error && <div className="mt-0.5 text-xs text-red-400">{t.error}</div>}
                    {!t.error && t.result != null && <div className="mt-0.5 line-clamp-2 text-xs text-subtle">{resultText(t.result)}</div>}
                  </div>
                ),
              },
              { key: "status", header: "Status", render: (t) => <Badge tone={statusTone(t.status)} dot>{TASK_STATUS_LABEL[t.status] ?? t.status}</Badge> },
              { key: "lvl", header: "Autonomia", render: (t) => <span className="text-muted">Nível {t.autonomy_level}</span> },
              { key: "agent", header: "Agente", render: (t) => <span className="text-muted">{agentName(t.assigned_agent_id)}</span> },
              { key: "upd", header: "Atualizada", render: (t) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(t.updated_at, tz)}</span> },
              {
                key: "actions",
                header: "",
                className: "text-right",
                render: (t) =>
                  t.status === "waiting_approval" && (canApprove || t.requested_by === session.user.id) ? (
                    <div className="flex justify-end gap-1.5">
                      {canApprove && (
                        <Button size="sm" variant="primary" loading={busy === `${t.id}:approve`} disabled={!!busy} onClick={() => act(t, "approve")}>
                          Aprovar
                        </Button>
                      )}
                      <Button size="sm" variant="danger" loading={busy === `${t.id}:cancel`} disabled={!!busy} onClick={() => act(t, "cancel")}>
                        Cancelar
                      </Button>
                    </div>
                  ) : null,
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
