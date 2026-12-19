"use client";

import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Loading } from "@/components/States";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/hooks";

export default function PermissionsPage() {
  const { data, error, loading, reload } = useAsync(() => api.roles());

  return (
    <>
      <PageHeader title="Permissões" description="Papéis e as permissões concedidas a cada um. Somente leitura — o backend aplica estas regras em toda requisição." />
      {loading && !data ? (
        <Card><Loading /></Card>
      ) : error ? (
        <Card><ErrorState message={error} onRetry={reload} /></Card>
      ) : !data?.length ? (
        <Card><EmptyState icon="shield" title="Nenhum papel definido" /></Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {data.map((r) => (
            <Card key={r.id} title={r.name} description={r.description || undefined}>
              {r.permissions.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {[...r.permissions].sort().map((p) => (
                    <code key={p} className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">
                      {p}
                    </code>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-subtle">Sem permissões.</p>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
