"use client";

import { useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading } from "@/components/States";
import { api, errorMessage, type Integration } from "@/lib/api";
import { fmtDateTime, statusTone } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

export default function IntegrationsPage() {
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const { data, error, loading, reload, setData } = useAsync(() => api.integrations());
  const [checking, setChecking] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  async function check(it: Integration) {
    setChecking(it.id);
    setCheckError(null);
    try {
      const updated = await api.checkIntegration(it.id);
      setData((prev) => prev?.map((x) => (x.id === it.id ? updated : x)));
    } catch (e) {
      setCheckError(`${it.name}: ${errorMessage(e)}`);
    } finally {
      setChecking(null);
    }
  }

  return (
    <>
      <PageHeader title="Integrações" description="Conectores com sistemas da empresa e provedores de IA. O status vem do health check real." />
      {checkError && (
        <div className="mb-4">
          <InlineError message={checkError} />
        </div>
      )}
      {loading && !data ? (
        <Card><Loading /></Card>
      ) : error ? (
        <Card><ErrorState message={error} onRetry={reload} /></Card>
      ) : !data?.length ? (
        <Card><EmptyState icon="plug" title="Nenhuma integração configurada" /></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((it) => (
            <Card key={it.id}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate font-medium">{it.name}</div>
                  <div className="text-xs text-subtle">{it.kind}</div>
                </div>
                <Badge tone={it.enabled ? statusTone(it.status) : "neutral"} dot>
                  {it.enabled ? it.status : "desativada"}
                </Badge>
              </div>
              <div className="mt-3 text-xs text-muted">
                {it.last_check_at ? `Última verificação: ${fmtDateTime(it.last_check_at, tz)}` : "Nunca verificada"}
              </div>
              {it.last_error && <div className="mt-2 rounded border border-red-500/20 bg-red-500/5 px-2 py-1.5 text-xs text-red-400">{it.last_error}</div>}
              {(can("integrations.manage") || can("integrations.read")) && (
                <div className="mt-4">
                  <Button size="sm" onClick={() => check(it)} loading={checking === it.id} disabled={!!checking}>
                    Verificar
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
