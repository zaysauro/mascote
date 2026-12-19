"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AutomationForm } from "@/components/AutomationForm";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { WebhookTokenBox } from "@/components/WebhookTokenBox";
import { api, type Automation } from "@/lib/api";
import {
  AUTOMATION_STATUS_LABEL,
  automationStatusTone,
  describeAction,
  describeTrigger,
  RUN_STATUS_LABEL,
  runStatusTone,
} from "@/lib/automations";
import { fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

export default function AutomationsPage() {
  const { session, can } = useSession();
  const router = useRouter();
  const tz = session.tenant.timezone;
  const canManage = can("automations.manage");
  const { data, error, loading, reload, setData } = useAsync(() => api.automations());
  const meta = useAsync(() => api.automationsMeta());
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<{ id: string; name: string; token: string } | null>(null);

  const eventLabel = (type: string) => meta.data?.event_types?.find((e) => e.type === type)?.label ?? type;

  function onCreated(a: Automation) {
    setCreating(false);
    if (a.webhook_token) {
      // Token is returned only once: keep it on this page and never navigate away automatically.
      const { webhook_token, ...rest } = a;
      setIssued({ id: a.id, name: a.name, token: webhook_token });
      setData((prev) => [rest as Automation, ...(prev ?? []).filter((x) => x.id !== a.id)]);
      return;
    }
    router.push(`/automacoes/${a.id}`);
  }

  return (
    <>
      <PageHeader
        title="Automações"
        description="Rotinas por agendamento, evento ou webhook que criam tarefas para os agentes ou enviam notificações."
        actions={
          <>
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
            {canManage && !creating && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Icon name="plus" className="h-3.5 w-3.5" />
                Nova automação
              </Button>
            )}
          </>
        }
      />

      {issued && (
        <>
          <p className="mb-2 text-sm text-muted">
            Automação <span className="font-medium text-fg">{issued.name}</span> criada.{" "}
            <Link href={`/automacoes/${issued.id}`} className="text-accent underline-offset-4 hover:underline">
              Abrir detalhes
            </Link>
          </p>
          <WebhookTokenBox automationId={issued.id} token={issued.token} onClose={() => setIssued(null)} />
        </>
      )}

      {creating && <AutomationForm meta={meta} onCancel={() => setCreating(false)} onCreated={onCreated} />}

      <Card bodyClassName="">
        {loading && !data ? (
          <Loading />
        ) : error && !data ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (
          <Table
            rows={data ?? []}
            rowKey={(a) => a.id}
            empty={
              <EmptyState
                icon="zap"
                title="Nenhuma automação criada"
                description="Automações executam rotinas recorrentes, reagem a eventos ou recebem chamadas de sistemas externos."
                action={
                  canManage && !creating ? (
                    <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
                      Criar a primeira automação
                    </Button>
                  ) : undefined
                }
              />
            }
            columns={[
              {
                key: "name",
                header: "Automação",
                render: (a) => (
                  <div className="max-w-xs">
                    <Link href={`/automacoes/${a.id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                      {a.name}
                    </Link>
                    {a.description && <div className="mt-0.5 line-clamp-2 text-xs text-subtle">{a.description}</div>}
                    {a.paused_reason && <div className="mt-0.5 line-clamp-2 text-xs text-amber-400">{a.paused_reason}</div>}
                  </div>
                ),
              },
              {
                key: "status",
                header: "Status",
                render: (a) => (
                  <div className="flex flex-col items-start gap-1">
                    <Badge tone={automationStatusTone(a.status)} dot>
                      {AUTOMATION_STATUS_LABEL[a.status] ?? a.status}
                    </Badge>
                    {!a.enabled && a.status !== "paused" && <Badge tone="neutral">Desativada</Badge>}
                  </div>
                ),
              },
              { key: "trigger", header: "Gatilho", render: (a) => <span className="text-xs text-muted">{describeTrigger(a.trigger, eventLabel, tz)}</span> },
              { key: "action", header: "Ação", render: (a) => <span className="whitespace-nowrap text-xs text-muted">{describeAction(a.action)}</span> },
              {
                key: "next",
                header: "Próxima execução",
                render: (a) => <span className="whitespace-nowrap text-xs text-muted">{a.next_run_at ? fmtDateTime(a.next_run_at, tz) : "—"}</span>,
              },
              {
                key: "last",
                header: "Última execução",
                render: (a) =>
                  a.last_status || a.last_run_at ? (
                    <div className="flex flex-col items-start gap-1">
                      {a.last_status && (
                        <Badge tone={runStatusTone(a.last_status)} dot>
                          {RUN_STATUS_LABEL[a.last_status] ?? a.last_status}
                        </Badge>
                      )}
                      {a.last_run_at && <span className="whitespace-nowrap text-xs text-subtle">{fmtDateTime(a.last_run_at, tz)}</span>}
                    </div>
                  ) : (
                    <span className="text-xs text-subtle">Nunca executada</span>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
