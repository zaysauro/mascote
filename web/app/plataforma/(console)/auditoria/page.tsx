"use client";

import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { platformApi } from "@/lib/api";
import { compactJson, fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";

export default function PlatformAuditPage() {
  const { data, error, loading, reload } = useAsync(() => platformApi.audit(100));
  return (
    <>
      <PageHeader
        title="Auditoria da plataforma"
        description="Ações dos operadores (últimos 100 eventos)."
        actions={
          <Button size="sm" onClick={reload} loading={loading}>
            <Icon name="refresh" className="h-3.5 w-3.5" />
            Atualizar
          </Button>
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
              { key: "at", header: "Quando", render: (e) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(e.at)}</span> },
              { key: "op", header: "Operador", render: (e) => e.operator_name ?? <span className="text-subtle">—</span> },
              { key: "ac", header: "Ação", render: (e) => <Badge tone="brand">{e.action}</Badge> },
              { key: "t", header: "Empresa", render: (e) => <span className="text-muted">{e.tenant_name ?? "—"}</span> },
              {
                key: "d",
                header: "Detalhes",
                render: (e) =>
                  e.details == null || (typeof e.details === "object" && Object.keys(e.details as object).length === 0) ? (
                    <span className="text-subtle">—</span>
                  ) : (
                    <code className="block max-w-md truncate font-mono text-[11px] text-muted" title={compactJson(e.details)}>
                      {compactJson(e.details)}
                    </code>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
