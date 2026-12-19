"use client";

import { useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, type AuditEvent } from "@/lib/api";
import { fmtDateTime, statusTone } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const ACTOR_LABEL: Record<AuditEvent["actor_type"], string> = { user: "Usuário", agent: "Agente", system: "Sistema" };

function details(v: unknown): string {
  if (v == null || (typeof v === "object" && Object.keys(v as object).length === 0)) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export default function AuditPage() {
  const { session } = useSession();
  const tz = session.tenant.timezone;
  const [limit, setLimit] = useState(100);
  const { data, error, loading, reload } = useAsync(() => api.audit(limit), [limit]);

  return (
    <>
      <PageHeader
        title="Auditoria"
        description="Registro imutável de ações de usuários, agentes e do sistema."
        actions={
          <>
            <Select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className="w-36" aria-label="Quantidade">
              {[50, 100, 200, 500].map((n) => (
                <option key={n} value={n}>Últimos {n}</option>
              ))}
            </Select>
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      />
      <Card bodyClassName="">
        {loading && !data ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (
          <Table
            rows={data ?? []}
            rowKey={(e) => e.id}
            empty={<EmptyState icon="list" title="Nenhum evento registrado" />}
            columns={[
              { key: "at", header: "Quando", render: (e) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(e.at, tz)}</span> },
              {
                key: "actor",
                header: "Ator",
                render: (e) => (
                  <div>
                    <div>{e.actor_name || "—"}</div>
                    <div className="text-xs text-subtle">{ACTOR_LABEL[e.actor_type] ?? e.actor_type}</div>
                  </div>
                ),
              },
              { key: "action", header: "Ação", render: (e) => <code className="font-mono text-xs">{e.action}</code> },
              { key: "res", header: "Recurso", render: (e) => <span className="break-all text-xs text-muted">{e.resource}</span> },
              { key: "out", header: "Resultado", render: (e) => <Badge tone={statusTone(e.outcome)}>{e.outcome}</Badge> },
              {
                key: "det",
                header: "Detalhes",
                render: (e) => {
                  const d = details(e.details);
                  return d ? <span className="line-clamp-2 max-w-xs break-all font-mono text-[11px] text-subtle" title={d}>{d}</span> : <span className="text-subtle">—</span>;
                },
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
