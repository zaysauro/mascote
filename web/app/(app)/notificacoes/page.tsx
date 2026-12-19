"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading } from "@/components/States";
import { Toggle } from "@/components/Toggle";
import { api, errorMessage, NOTIFICATIONS_CHANGED_EVENT, type AppNotification } from "@/lib/api";
import { CHANNEL_LABEL, NOTIFICATION_STATUS_LABEL, notificationStatusTone, PRIORITY_LABEL, priorityTone } from "@/lib/automations";
import { fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

function notifyChanged() {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
}

export default function NotificationsPage() {
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const canOutbox = can("audit.read");
  const [outbox, setOutbox] = useState(false);
  const all = outbox && canOutbox;
  const { data, error, loading, reload, setData } = useAsync(() => api.notifications(all), [all]);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isUnread = (n: AppNotification) => !n.read_at && n.channel === "dashboard";
  const unread = (data ?? []).filter(isUnread).length;

  async function markRead(n: AppNotification) {
    setBusy(n.id);
    setActionError(null);
    try {
      await api.markNotificationRead(n.id);
      const now = new Date().toISOString();
      setData((prev) => prev?.map((x) => (x.id === n.id ? { ...x, read_at: x.read_at ?? now } : x)));
      notifyChanged();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function markAll() {
    setBusy("all");
    setActionError(null);
    try {
      await api.markAllNotificationsRead();
      const now = new Date().toISOString();
      setData((prev) => prev?.map((x) => (x.read_at || x.channel !== "dashboard" ? x : { ...x, read_at: now })));
      notifyChanged();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Notificações"
        description={
          all
            ? "Outbox da empresa: todas as notificações geradas, por qualquer canal."
            : "Alertas enviados a você pelas automações e agentes."
        }
        actions={
          <>
            {canOutbox && (
              <span className="flex items-center gap-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-xs text-muted">
                Outbox da empresa
                <Toggle checked={outbox} onChange={setOutbox} label="Mostrar outbox da empresa" />
              </span>
            )}
            {!all && (
              <Button onClick={markAll} loading={busy === "all"} disabled={!!busy || unread === 0}>
                Marcar todas como lidas
              </Button>
            )}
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

      <Card bodyClassName="" title={all ? "Outbox" : "Suas notificações"} description={data && !all ? `${unread} não lida(s)` : undefined}>
        {loading && !data ? (
          <Loading />
        ) : error && !data ? (
          <ErrorState message={error} onRetry={reload} />
        ) : !data?.length ? (
          <EmptyState icon="bell" title={all ? "Nenhuma notificação na outbox" : "Nenhuma notificação"} description="Notificações aparecem aqui quando automações ou agentes enviam alertas." />
        ) : (
          <ul className="divide-y divide-line">
            {data.map((n) => {
              const unreadItem = !all && isUnread(n);
              return (
                <li key={n.id} className={`flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between ${unreadItem ? "bg-surface-2/50" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {unreadItem && <span className="h-2 w-2 shrink-0 rounded-full bg-brand" aria-label="Não lida" />}
                      <span className={`text-sm ${unreadItem ? "font-semibold text-fg" : "text-fg"}`}>{n.title}</span>
                    </div>
                    {n.body && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{n.body}</p>}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">{CHANNEL_LABEL[n.channel] ?? n.channel}</Badge>
                      <Badge tone={priorityTone(n.priority)}>{PRIORITY_LABEL[n.priority] ?? n.priority}</Badge>
                      <Badge tone={notificationStatusTone(n.status)} dot>
                        {NOTIFICATION_STATUS_LABEL[n.status] ?? n.status}
                      </Badge>
                      {n.simulated && (
                        <Badge tone="warning">
                          <Icon name="alert" className="h-3 w-3" />
                          Simulado — nada foi enviado
                        </Badge>
                      )}
                      {n.attempts != null && n.attempts > 1 && <span className="text-xs text-subtle">{n.attempts} tentativas</span>}
                    </div>
                    {n.status === "deferred" && n.deliver_after && (
                      <p className="mt-1.5 text-xs text-amber-400">Adiada pelo horário de silêncio até {fmtDateTime(n.deliver_after, tz)}.</p>
                    )}
                    {(n.status === "skipped" || n.status === "failed") && n.error && (
                      <p className={`mt-1.5 text-xs ${n.status === "failed" ? "text-red-400" : "text-muted"}`}>
                        {n.status === "failed" ? "Falha: " : "Motivo: "}
                        {n.error}
                      </p>
                    )}
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-subtle">
                      <span>Criada em {fmtDateTime(n.created_at, tz)}</span>
                      {n.sent_at && <span>{n.simulated ? "Simulada em" : "Enviada em"} {fmtDateTime(n.sent_at, tz)}</span>}
                      {n.read_at && <span>Lida em {fmtDateTime(n.read_at, tz)}</span>}
                      {n.automation_id && can("automations.read") && (
                        <Link href={`/automacoes/${n.automation_id}`} className="text-accent underline-offset-4 hover:underline">
                          Automação
                        </Link>
                      )}
                      {n.task_id && (
                        <Link href={`/tarefas/${n.task_id}`} className="text-accent underline-offset-4 hover:underline">
                          Tarefa
                        </Link>
                      )}
                      {typeof n.link === "string" && n.link.startsWith("/") && !n.link.startsWith("//") && (
                        <Link href={n.link} className="font-medium text-accent underline-offset-4 hover:underline">
                          Abrir
                        </Link>
                      )}
                    </div>
                  </div>
                  {unreadItem && (
                    <Button size="sm" variant="ghost" onClick={() => markRead(n)} loading={busy === n.id} disabled={!!busy}>
                      Marcar como lida
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
