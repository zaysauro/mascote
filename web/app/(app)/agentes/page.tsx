"use client";

import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, type Agent } from "@/lib/api";
import { useAsync, useDepartmentNames } from "@/lib/hooks";

const KIND_LABEL: Record<Agent["kind"], string> = { executive: "Executivo", manager: "Gerente", specialist: "Especialista" };
const AUTONOMY_LABEL: Record<number, string> = {
  1: "1 · Somente consulta",
  2: "2 · Sugere ações",
  3: "3 · Executa com aprovação",
  4: "4 · Executa autonomamente",
};

export default function AgentsPage() {
  const { data, error, loading, reload } = useAsync(() => api.agents());
  const deps = useDepartmentNames();

  return (
    <>
      <PageHeader title="Agentes" description="Funcionários digitais configurados para esta empresa." />
      <Card bodyClassName="">
        {loading && !data ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (
          <Table
            rows={data ?? []}
            rowKey={(a) => a.id}
            empty={<EmptyState icon="bot" title="Nenhum agente configurado" />}
            columns={[
              {
                key: "name",
                header: "Agente",
                render: (a) => (
                  <div>
                    <div className="font-medium">{a.name}</div>
                    <div className="text-xs text-subtle">{KIND_LABEL[a.kind] ?? a.kind}</div>
                  </div>
                ),
              },
              { key: "dep", header: "Departamento", render: (a) => <span className="text-muted">{a.department_id ? deps.name(a.department_id) : "Toda a empresa"}</span> },
              { key: "aut", header: "Autonomia", render: (a) => <span className="text-muted">{AUTONOMY_LABEL[a.autonomy_level] ?? a.autonomy_level}</span> },
              {
                key: "tools",
                header: "Ferramentas",
                render: (a) =>
                  a.tools.length ? (
                    <div className="flex max-w-xs flex-wrap gap-1">
                      {a.tools.map((t) => (
                        <code key={t} className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] text-muted">
                          {t}
                        </code>
                      ))}
                    </div>
                  ) : (
                    <span className="text-subtle">—</span>
                  ),
              },
              { key: "model", header: "Modelo", render: (a) => <span className="text-xs text-muted">{a.provider} · {a.model}</span> },
              { key: "st", header: "Status", render: (a) => <Badge tone={a.is_active ? "success" : "neutral"} dot>{a.is_active ? "Ativo" : "Inativo"}</Badge> },
            ]}
          />
        )}
      </Card>
    </>
  );
}
