"use client";

import { useState, type FormEvent } from "react";
import { api, ApiError, detailedErrorMessage, type CustomDomain } from "@/lib/api";
import { fmtDateTime, type Tone } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Card } from "./Card";
import { CopyField } from "./Copy";
import { Dialog } from "./Dialog";
import { EmptyState } from "./EmptyState";
import { Field, Input } from "./Input";
import { ErrorState, InlineError, InlineSuccess, Loading } from "./States";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Pendente", tone: "warning" },
  verified: { label: "Verificado", tone: "success" },
  failed: { label: "Falhou", tone: "danger" },
};

const DOMAIN_RE = /^(?=.{3,253}$)(?!-)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;

/** White label → custom domains (settings.manage). */
export function DomainsCard({ timeZone }: { timeZone?: string }) {
  const list = useAsync(() => api.domains());
  const [domain, setDomain] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<CustomDomain | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    const d = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    setError(null);
    setOk(null);
    if (!DOMAIN_RE.test(d)) {
      setError("Informe um domínio válido, ex.: painel.suaempresa.com.br");
      return;
    }
    setAdding(true);
    try {
      const created = await api.addDomain(d);
      if (created?.id) list.setData((prev) => [...(prev ?? []).filter((x) => x.id !== created.id), created]);
      else list.reload();
      setDomain("");
      setOk(`Domínio ${d} adicionado. Crie o registro TXT abaixo e clique em Verificar.`);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? "Domínio indisponível: ele já está em uso."
          : err instanceof ApiError && err.status === 422
            ? `Domínio inválido. ${err.message}`
            : detailedErrorMessage(err),
      );
    } finally {
      setAdding(false);
    }
  }

  async function verify(d: CustomDomain) {
    setBusy(d.id);
    setError(null);
    setOk(null);
    try {
      const res = await api.verifyDomain(d.id);
      if (res?.id) list.setData((prev) => prev?.map((x) => (x.id === d.id ? res : x)));
      else list.reload();
      if (res?.status === "verified") setOk(`${d.domain} verificado.`);
      else setError(`${d.domain} ainda não foi verificado${res?.last_error ? `: ${res.last_error}` : "."} A propagação de DNS pode levar alguns minutos.`);
    } catch (err) {
      setError(detailedErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    const d = removing;
    setBusy(d.id);
    setError(null);
    setOk(null);
    try {
      await api.removeDomain(d.id);
      list.setData((prev) => prev?.filter((x) => x.id !== d.id));
      setOk(`${d.domain} removido.`);
      setRemoving(null);
    } catch (err) {
      setError(detailedErrorMessage(err));
      setRemoving(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card
      className="mt-4"
      title="Domínios próprios"
      description="Acesse o painel pelo domínio da sua empresa. A tela de login reconhece o domínio verificado e aplica esta identidade visual automaticamente."
    >
      <form onSubmit={add} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Field label="Novo domínio" className="flex-1">
          <Input
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="painel.suaempresa.com.br"
            autoCapitalize="none"
            spellCheck={false}
            className="font-mono"
          />
        </Field>
        <Button type="submit" variant="primary" loading={adding} disabled={!domain.trim()}>
          Adicionar domínio
        </Button>
      </form>
      <div className="mt-3 space-y-2 empty:hidden">
        <InlineError message={error} />
        <InlineSuccess message={ok} />
      </div>

      <div className="mt-4">
        {list.loading && !list.data ? (
          <Loading />
        ) : list.error ? (
          <ErrorState message={list.error} onRetry={list.reload} />
        ) : !list.data?.length ? (
          <EmptyState icon="building" title="Nenhum domínio configurado" description="Adicione um domínio e confirme a propriedade com um registro DNS TXT." />
        ) : (
          <ul className="space-y-3">
            {list.data.map((d) => {
              const st = STATUS[d.status] ?? { label: d.status, tone: "neutral" as Tone };
              return (
                <li key={d.id} className="rounded-md border border-line bg-surface-2/50 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-all font-mono text-sm text-fg">{d.domain}</span>
                        <Badge tone={st.tone} dot>{st.label}</Badge>
                      </div>
                      <div className="mt-0.5 text-xs text-subtle">
                        {d.status === "verified" && d.verified_at
                          ? `Verificado em ${fmtDateTime(d.verified_at, timeZone)}`
                          : d.last_check_at
                            ? `Última verificação em ${fmtDateTime(d.last_check_at, timeZone)}`
                            : `Adicionado em ${fmtDateTime(d.created_at, timeZone)}`}
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      {d.status !== "verified" && (
                        <Button size="sm" onClick={() => verify(d)} loading={busy === d.id}>
                          Verificar
                        </Button>
                      )}
                      <Button size="sm" variant="danger" onClick={() => setRemoving(d)} disabled={busy === d.id}>
                        Remover
                      </Button>
                    </div>
                  </div>
                  {d.last_error && d.status !== "verified" && (
                    <p className="mt-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-xs text-red-400">{d.last_error}</p>
                  )}
                  {d.status !== "verified" && (
                    <div className="mt-3 space-y-2 border-t border-line pt-3">
                      <p className="text-xs text-muted">
                        No provedor de DNS do domínio, crie um registro <strong className="text-fg">TXT</strong> com os valores abaixo. Depois, aponte o domínio
                        para este servidor e clique em Verificar.
                      </p>
                      <CopyField label="Nome (host)" value={d.txt_name} />
                      <CopyField label="Valor" value={d.txt_value} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Dialog
        open={!!removing}
        title={`Remover ${removing?.domain ?? ""}?`}
        description="O painel deixa de responder por este domínio. Para usá-lo de novo, será preciso adicioná-lo e verificá-lo outra vez."
        onClose={() => setRemoving(null)}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setRemoving(null)}>Cancelar</Button>
            <Button type="button" variant="danger" onClick={confirmRemove} loading={!!removing && busy === removing.id}>
              Remover domínio
            </Button>
          </>
        }
      />
    </Card>
  );
}
