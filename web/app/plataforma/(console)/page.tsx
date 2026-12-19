"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { InviteLinkBox } from "@/components/Copy";
import { Dialog } from "@/components/Dialog";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Textarea } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { ApiError, errorMessage, platformApi, type PlatformTenant } from "@/lib/api";
import { fmtDateTime, fmtInt } from "@/lib/format";
import { useAsync } from "@/lib/hooks";

export default function PlatformTenantsPage() {
  const tenants = useAsync(() => platformApi.tenants());
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [invite, setInvite] = useState<{ tenant: string; url: string; expires: string | null } | null>(null);
  const [suspending, setSuspending] = useState<PlatformTenant | null>(null);
  const [reason, setReason] = useState("");
  const [suspendError, setSuspendError] = useState<string | null>(null);

  function replace(t: PlatformTenant | undefined, id: string) {
    if (t && typeof t === "object" && t.id) tenants.setData((prev) => prev?.map((x) => (x.id === id ? { ...x, ...t } : x)));
    else tenants.reload();
  }

  async function reactivate(t: PlatformTenant) {
    setBusy(t.id);
    setActionError(null);
    setOk(null);
    try {
      replace(await platformApi.reactivateTenant(t.id), t.id);
      setOk(`${t.name} foi reativada.`);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function newInvite(t: PlatformTenant) {
    setBusy(t.id);
    setActionError(null);
    setOk(null);
    try {
      const r = await platformApi.ownerInvite(t.id);
      setInvite({ tenant: t.name, url: r.invite_url, expires: r.expires_at ?? null });
    } catch (e) {
      setActionError(
        e instanceof ApiError && e.status === 409 ? `O proprietário de ${t.name} já ativou a conta; não é possível gerar novo convite.` : errorMessage(e),
      );
    } finally {
      setBusy(null);
    }
  }

  async function confirmSuspend(e: FormEvent) {
    e.preventDefault();
    if (!suspending) return;
    const r = reason.trim();
    if (r.length < 3) {
      setSuspendError("Informe o motivo da suspensão.");
      return;
    }
    const t = suspending;
    setBusy(t.id);
    setSuspendError(null);
    try {
      replace(await platformApi.suspendTenant(t.id, r), t.id);
      setOk(`${t.name} foi suspensa.`);
      setSuspending(null);
    } catch (err) {
      setSuspendError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Empresas"
        description="Metadados das empresas desta instalação. O console não dá acesso a conversas, memória, tarefas ou indicadores."
        actions={
          <>
            <Button size="sm" onClick={tenants.reload} loading={tenants.loading}>
              <Icon name="refresh" className="h-3.5 w-3.5" />
              Atualizar
            </Button>
            <Link href="/plataforma/nova-empresa" className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3.5 text-sm font-medium text-brand-fg hover:brightness-110">
              <Icon name="plus" className="h-3.5 w-3.5" />
              Nova empresa
            </Link>
          </>
        }
      />

      {invite && (
        <InviteLinkBox title="Novo convite do proprietário" who={invite.tenant} path={invite.url} expiresAt={invite.expires} onClose={() => setInvite(null)} />
      )}
      <div className="mb-4 space-y-2 empty:hidden">
        <InlineError message={actionError} />
        <InlineSuccess message={ok} />
      </div>

      <Card bodyClassName="">
        {tenants.loading && !tenants.data ? (
          <Loading />
        ) : tenants.error ? (
          <ErrorState message={tenants.error} onRetry={tenants.reload} />
        ) : (
          <Table
            rows={tenants.data ?? []}
            rowKey={(t) => t.id}
            empty={
              <EmptyState
                icon="building"
                title="Nenhuma empresa cadastrada"
                description="Crie a primeira empresa e envie o convite ao proprietário."
                action={<Link href="/plataforma/nova-empresa" className="text-sm text-accent underline-offset-4 hover:underline">Nova empresa</Link>}
              />
            }
            columns={[
              {
                key: "n",
                header: "Empresa",
                render: (t) => (
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 font-medium">
                      {t.name}
                      {t.owner_pending && <Badge tone="warning">Proprietário pendente</Badge>}
                    </div>
                    <div className="font-mono text-xs text-subtle">{t.slug}</div>
                  </div>
                ),
              },
              {
                key: "s",
                header: "Status",
                render: (t) =>
                  t.is_active ? (
                    <Badge tone="success" dot>Ativo</Badge>
                  ) : (
                    <div className="max-w-[14rem]">
                      <Badge tone="danger" dot>Suspenso</Badge>
                      {t.suspended_reason && <div className="mt-1 text-xs text-subtle">{t.suspended_reason}</div>}
                    </div>
                  ),
              },
              {
                key: "u",
                header: "Usuários",
                render: (t) => (
                  <div className="tabular-nums">
                    {fmtInt(t.users_total)}
                    <div className="text-xs text-subtle">{fmtInt(t.users_active_30d)} ativos em 30 dias</div>
                  </div>
                ),
              },
              { key: "a", header: "Última atividade", render: (t) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(t.last_activity_at)}</span> },
              { key: "d", header: "Domínios", render: (t) => <span className="tabular-nums text-muted">{fmtInt(t.domains_verified)} verificado(s)</span> },
              { key: "c", header: "Criada em", render: (t) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(t.created_at)}</span> },
              {
                key: "x",
                header: <span className="sr-only">Ações</span>,
                className: "text-right",
                render: (t) => (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {t.owner_pending && (
                      <Button size="sm" onClick={() => newInvite(t)} disabled={busy === t.id}>
                        Novo convite do proprietário
                      </Button>
                    )}
                    {t.is_active ? (
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy === t.id}
                        onClick={() => {
                          setReason("");
                          setSuspendError(null);
                          setSuspending(t);
                        }}
                      >
                        Suspender
                      </Button>
                    ) : (
                      <Button size="sm" variant="primary" loading={busy === t.id} onClick={() => reactivate(t)}>
                        Reativar
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>

      <Dialog
        open={!!suspending}
        title={`Suspender ${suspending?.name ?? ""}`}
        description="A suspensão bloqueia o login e as sessões da empresa e pausa o trabalho em segundo plano. Nenhum dado é apagado."
        onClose={() => setSuspending(null)}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setSuspending(null)}>Cancelar</Button>
            <Button type="submit" form="suspend-form" variant="danger" loading={!!suspending && busy === suspending.id}>
              Suspender empresa
            </Button>
          </>
        }
      >
        <form id="suspend-form" onSubmit={confirmSuspend} className="space-y-3">
          <Field label="Motivo" hint="Fica registrado na auditoria da plataforma e visível nesta lista.">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} required />
          </Field>
          <InlineError message={suspendError} />
        </form>
      </Dialog>
    </>
  );
}
