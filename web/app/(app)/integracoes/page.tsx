"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ConfigFields } from "@/components/ConfigFields";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading } from "@/components/States";
import { api, errorMessage, type Integration, type IntegrationType } from "@/lib/api";
import { fmtDateTime, INTEGRATION_STATUS_LABEL, statusTone } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { configFromDraft, draftFromConfig, type ConfigDraft } from "@/lib/integrationConfig";
import { useSession } from "@/lib/session";

function NewIntegrationForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (it: Integration) => void }) {
  const types = useAsync(() => api.integrationTypes());
  const [kind, setKind] = useState("");
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<ConfigDraft>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const type: IntegrationType | undefined = types.data?.find((t) => t.kind === kind);

  function chooseType(k: string) {
    setKind(k);
    const t = types.data?.find((x) => x.kind === k);
    setDraft(t ? draftFromConfig(t.config_fields, {}) : {});
    setFieldErrors({});
    if (t && !name.trim()) setName(t.label);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!type) {
      setErr("Escolha o tipo de integração.");
      return;
    }
    if (!name.trim()) {
      setErr("Informe um nome.");
      return;
    }
    const { config, errors } = configFromDraft(type.config_fields, draft);
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      setErr("Corrija os campos destacados.");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      onCreated(await api.createIntegration({ kind: type.kind, name: name.trim(), config }));
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  return (
    <Card className="mb-4" title="Nova integração" description="A credencial é definida depois, na página da integração, e nunca é exibida novamente.">
      {types.loading && !types.data ? (
        <Loading label="Carregando tipos…" />
      ) : types.error ? (
        <ErrorState message={types.error} onRetry={types.reload} />
      ) : !types.data?.length ? (
        <EmptyState icon="plug" title="Nenhum tipo de integração disponível" />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Tipo">
              <Select value={kind} onChange={(e) => chooseType(e.target.value)} autoFocus>
                <option value="">Selecione…</option>
                {types.data.map((t) => (
                  <option key={t.kind} value={t.kind}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Nome">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Ex.: ERP produção" />
            </Field>
          </div>
          {type && (
            <div className="rounded-md border border-line p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
                Configuração
                {type.secret_required && <Badge tone="warning">Requer {type.secret_label || "credencial"}</Badge>}
              </div>
              <ConfigFields fields={type.config_fields} draft={draft} onChange={setDraft} errors={fieldErrors} disabled={saving} />
            </div>
          )}
          <InlineError message={err} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" loading={saving} disabled={!type}>
              Criar integração
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

export default function IntegrationsPage() {
  const { session, can } = useSession();
  const router = useRouter();
  const tz = session.tenant.timezone;
  const canManage = can("integrations.manage");
  const { data, error, loading, reload, setData } = useAsync(() => api.integrations());
  const [checking, setChecking] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  async function check(it: Integration) {
    setChecking(it.id);
    setCheckError(null);
    try {
      const updated = await api.checkIntegration(it.id);
      setData((prev) => prev?.map((x) => (x.id === it.id ? { ...x, ...updated } : x)));
    } catch (e) {
      setCheckError(`${it.name}: ${errorMessage(e)}`);
    } finally {
      setChecking(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Integrações"
        description="Conectores com sistemas da empresa e provedores de IA. O status vem do health check real."
        actions={
          <>
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
            {canManage && !creating && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Icon name="plus" className="h-3.5 w-3.5" />
                Nova integração
              </Button>
            )}
          </>
        }
      />
      {creating && <NewIntegrationForm onCancel={() => setCreating(false)} onCreated={(it) => router.push(`/integracoes/${it.id}`)} />}
      {checkError && (
        <div className="mb-4">
          <InlineError message={checkError} />
        </div>
      )}
      {loading && !data ? (
        <Card><Loading /></Card>
      ) : error && !data ? (
        <Card><ErrorState message={error} onRetry={reload} /></Card>
      ) : !data?.length ? (
        <Card>
          <EmptyState
            icon="plug"
            title="Nenhuma integração configurada"
            action={
              canManage && !creating ? (
                <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
                  Nova integração
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((it) => (
            <Card key={it.id} className="flex flex-col" bodyClassName="flex flex-1 flex-col p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link href={`/integracoes/${it.id}`} className="block truncate font-medium text-fg underline-offset-4 hover:underline">
                    {it.name}
                  </Link>
                  <div className="text-xs text-subtle">{it.kind}</div>
                </div>
                <Badge tone={it.enabled ? statusTone(it.status) : "neutral"} dot>
                  {it.enabled ? (INTEGRATION_STATUS_LABEL[it.status] ?? it.status) : "Desativada"}
                </Badge>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                {it.has_secret !== undefined &&
                  (it.has_secret ? (
                    <Badge tone="success">
                      <Icon name="lock" className="h-3 w-3" />
                      Credencial configurada
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Sem credencial</Badge>
                  ))}
                <span className="text-muted">{it.last_check_at ? `Última verificação: ${fmtDateTime(it.last_check_at, tz)}` : "Nunca verificada"}</span>
              </div>
              {it.last_error && <div className="mt-2 line-clamp-3 rounded border border-red-500/20 bg-red-500/5 px-2 py-1.5 text-xs text-red-400">{it.last_error}</div>}
              <div className="mt-auto flex gap-2 pt-4">
                {canManage && (
                  <Button size="sm" onClick={() => check(it)} loading={checking === it.id} disabled={!!checking}>
                    Verificar
                  </Button>
                )}
                <Link href={`/integracoes/${it.id}`} className="inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg">
                  {canManage ? "Gerenciar" : "Detalhes"}
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
