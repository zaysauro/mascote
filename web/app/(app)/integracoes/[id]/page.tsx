"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ConfigFields } from "@/components/ConfigFields";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { Toggle } from "@/components/Toggle";
import { api, errorMessage, type Capability, type IntegrationDetail, type IntegrationType } from "@/lib/api";
import { compactJson, fmtDateTime, INTEGRATION_STATUS_LABEL, LEVEL_LABEL, levelTone, statusTone } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { configFromDraft, draftFromConfig, type ConfigDraft } from "@/lib/integrationConfig";
import { useSession } from "@/lib/session";

const LEVELS = [1, 2, 3, 4];

function ConfigCard({ it, type, canManage, onSaved }: {
  it: IntegrationDetail;
  type: IntegrationType | undefined;
  canManage: boolean;
  onSaved: (patch: Partial<IntegrationDetail>) => void;
}) {
  const fields = type?.config_fields ?? [];
  const [name, setName] = useState(it.name);
  const [draft, setDraft] = useState<ConfigDraft>(() => draftFromConfig(fields, it.config));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setErr("Informe um nome.");
      return;
    }
    const { config, errors } = configFromDraft(fields, draft, it.config ?? {});
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      setErr("Corrija os campos destacados.");
      setOk(null);
      return;
    }
    setSaving(true);
    setErr(null);
    setOk(null);
    try {
      const updated = await api.updateIntegration(it.id, { name: name.trim(), ...(type ? { config } : {}) });
      onSaved({ ...updated, name: updated?.name ?? name.trim(), config: updated?.config ?? config });
      setOk("Configuração salva.");
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setSaving(false);
    }
  }

  const entries = Object.entries(it.config ?? {});

  if (!canManage) {
    return (
      <Card title="Configuração">
        {entries.length === 0 ? (
          <p className="text-sm text-subtle">Sem configuração.</p>
        ) : (
          <dl className="space-y-2 text-sm">
            {entries.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[minmax(0,10rem)_1fr] gap-3">
                <dt className="truncate text-muted">{fields.find((f) => f.name === k)?.label ?? k}</dt>
                <dd className="break-all font-mono text-xs text-fg">{compactJson(v)}</dd>
              </div>
            ))}
          </dl>
        )}
      </Card>
    );
  }

  return (
    <Card title="Configuração" description={type ? type.label : "Tipo desconhecido: apenas o nome pode ser editado."}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nome">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        {type && <ConfigFields fields={fields} draft={draft} onChange={setDraft} errors={fieldErrors} disabled={saving} />}
        <InlineError message={err} />
        <InlineSuccess message={ok} />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={saving}>
            Salvar
          </Button>
        </div>
      </form>
    </Card>
  );
}

function CredentialCard({ it, type, canManage, tz, onSaved }: {
  it: IntegrationDetail;
  type: IntegrationType | undefined;
  canManage: boolean;
  tz: string;
  onSaved: (patch: Partial<IntegrationDetail>) => void;
}) {
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const label = type?.secret_label || "Credencial";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!secret) {
      setErr("Informe a credencial.");
      return;
    }
    setSaving(true);
    setErr(null);
    setOk(null);
    try {
      const r = await api.setIntegrationCredentials(it.id, secret);
      setSecret("");
      onSaved({ has_secret: r?.has_secret ?? true, secret_set_at: r?.secret_set_at ?? new Date().toISOString() });
      setOk("Credencial salva. Ela não será exibida novamente.");
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Credencial" description={type?.secret_required ? `Obrigatória para este tipo (${label}).` : "Armazenada criptografada; somente escrita."}>
      <div className="mb-3 flex items-center gap-2 text-sm">
        <Icon name="lock" className={`h-4 w-4 ${it.has_secret ? "text-emerald-400" : "text-subtle"}`} />
        {it.has_secret ? (
          <span className="text-fg">{it.secret_set_at ? `Credencial configurada em ${fmtDateTime(it.secret_set_at, tz)}` : "Credencial configurada"}</span>
        ) : (
          <span className="text-muted">Nenhuma credencial definida</span>
        )}
      </div>
      {canManage && (
        <form onSubmit={submit} className="space-y-3">
          <Field label={it.has_secret ? `Substituir ${label.toLowerCase()}` : label}>
            <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" spellCheck={false} />
          </Field>
          <InlineError message={err} />
          <InlineSuccess message={ok} />
          <div className="flex justify-end">
            <Button type="submit" loading={saving} disabled={!secret}>
              Definir credencial
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function CapabilitiesCard({ it, canManage, onChange }: {
  it: IntegrationDetail;
  canManage: boolean;
  onChange: (caps: Capability[]) => void;
}) {
  const isMcp = it.kind === "mcp";
  const editable = isMcp && canManage;
  const caps = it.capabilities ?? [];
  const [syncing, setSyncing] = useState(false);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function sync() {
    setSyncing(true);
    setErr(null);
    try {
      const r = await api.syncIntegrationTools(it.id);
      if (Array.isArray(r)) onChange(r);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSyncing(false);
    }
  }

  async function patchTool(c: Capability, data: { enabled?: boolean; level?: number }) {
    setBusyTool(c.name);
    setErr(null);
    try {
      const r = await api.updateIntegrationTool(it.id, c.name, data);
      onChange(caps.map((x) => (x.name === c.name ? { ...x, ...data, ...(r ?? {}) } : x)));
    } catch (e) {
      setErr(`${c.name}: ${errorMessage(e)}`);
    } finally {
      setBusyTool(null);
    }
  }

  return (
    <Card
      title="Capacidades"
      description="Ferramentas que os agentes podem usar e o nível de risco de cada uma."
      bodyClassName=""
      actions={
        editable ? (
          <Button size="sm" onClick={sync} loading={syncing}>
            <Icon name="refresh" className="h-3.5 w-3.5" />
            Sincronizar ferramentas
          </Button>
        ) : undefined
      }
    >
      {err && (
        <div className="px-4 pt-4">
          <InlineError message={err} />
        </div>
      )}
      <Table
        rows={caps}
        rowKey={(c) => c.name}
        empty={
          <EmptyState
            icon="zap"
            title="Nenhuma capacidade"
            description={editable ? "Use “Sincronizar ferramentas” para descobrir as ferramentas do servidor MCP." : undefined}
          />
        }
        columns={[
          {
            key: "name",
            header: "Ferramenta",
            render: (c) => (
              <div className="max-w-md">
                <code className="font-mono text-xs text-fg">{c.name}</code>
                {c.description && <div className="mt-0.5 line-clamp-2 text-xs text-subtle">{c.description}</div>}
              </div>
            ),
          },
          {
            key: "level",
            header: "Nível",
            render: (c) =>
              editable ? (
                <Select
                  value={String(c.level)}
                  onChange={(e) => patchTool(c, { level: Number(e.target.value) })}
                  disabled={busyTool === c.name}
                  className="h-8 w-56 text-xs"
                  aria-label={`Nível de ${c.name}`}
                >
                  {LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {l} · {LEVEL_LABEL[l]}
                    </option>
                  ))}
                </Select>
              ) : (
                <Badge tone={levelTone(c.level)}>
                  {c.level} · {LEVEL_LABEL[c.level] ?? `Nível ${c.level}`}
                </Badge>
              ),
          },
          {
            key: "enabled",
            header: "Ativa",
            className: "text-right",
            render: (c) =>
              editable ? (
                <div className="flex justify-end">
                  <Toggle checked={c.enabled} onChange={(n) => patchTool(c, { enabled: n })} disabled={busyTool === c.name} label={`Ativar ${c.name}`} />
                </div>
              ) : (
                <Badge tone={c.enabled ? "success" : "neutral"}>{c.enabled ? "Ativa" : "Inativa"}</Badge>
              ),
          },
        ]}
      />
    </Card>
  );
}

export default function IntegrationDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const canManage = can("integrations.manage");
  const { data, error, loading, reload, setData } = useAsync(() => api.integration(id), [id]);
  const types = useAsync(() => api.integrationTypes());
  const [busy, setBusy] = useState<"check" | "toggle" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const patch = (p: Partial<IntegrationDetail>) => setData((prev) => (prev ? { ...prev, ...p } : prev));

  async function check() {
    setBusy("check");
    setActionError(null);
    try {
      const r = await api.checkIntegration(id);
      patch({ status: r.status, last_check_at: r.last_check_at, last_error: r.last_error, enabled: r.enabled });
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function toggleEnabled(next: boolean) {
    setBusy("toggle");
    setActionError(null);
    try {
      const r = await api.updateIntegration(id, { enabled: next });
      patch({ enabled: r?.enabled ?? next, ...(r?.status ? { status: r.status } : {}) });
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const back = (
    <Link href="/integracoes" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      ← Integrações
    </Link>
  );

  if (!data) {
    return (
      <>
        {back}
        <PageHeader title="Integração" />
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : <EmptyState icon="plug" title="Integração não encontrada" />}</Card>
      </>
    );
  }

  const it = data;
  const type = types.data?.find((t) => t.kind === it.kind);

  return (
    <>
      {back}
      <PageHeader
        title={it.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-subtle">{type?.label ?? it.kind}</span>
            <Badge tone={it.enabled ? statusTone(it.status) : "neutral"} dot>
              {it.enabled ? (INTEGRATION_STATUS_LABEL[it.status] ?? it.status) : "Desativada"}
            </Badge>
          </span>
        }
        actions={
          <>
            {canManage && (
              <span className="flex items-center gap-2 text-sm text-muted">
                {it.enabled ? "Ativada" : "Desativada"}
                <Toggle checked={it.enabled} onChange={toggleEnabled} disabled={busy === "toggle"} label={it.enabled ? "Desativar integração" : "Ativar integração"} />
              </span>
            )}
            {canManage && (
              <Button onClick={check} loading={busy === "check"} disabled={!!busy}>
                Verificar
              </Button>
            )}
            <Button onClick={reload} loading={loading} aria-label="Atualizar">
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      />

      {(actionError || error) && (
        <div className="mb-4 space-y-2">
          <InlineError message={actionError} />
          {error && <InlineError message={`Falha ao atualizar: ${error}. Exibindo os últimos dados recebidos.`} />}
        </div>
      )}

      <Card className="mb-4" title="Saúde" description="Resultado do último health check">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="text-muted">{it.last_check_at ? `Última verificação: ${fmtDateTime(it.last_check_at, tz)}` : "Nunca verificada"}</span>
        </div>
        {it.last_error && <p className="mt-3 whitespace-pre-wrap rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-400">{it.last_error}</p>}
      </Card>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        {types.loading && !types.data ? (
          <Card title="Configuração"><Loading /></Card>
        ) : (
          <ConfigCard key={`${it.id}:${type?.kind ?? "none"}`} it={it} type={type} canManage={canManage} onSaved={patch} />
        )}
        <CredentialCard it={it} type={type} canManage={canManage} tz={tz} onSaved={patch} />
      </div>

      <CapabilitiesCard it={it} canManage={canManage} onChange={(caps) => patch({ capabilities: caps })} />
    </>
  );
}
