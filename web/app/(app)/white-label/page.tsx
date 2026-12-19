"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { DomainsCard } from "@/components/DomainsCard";
import { Field, Input, Select } from "@/components/Input";
import { NotificationPolicyCard } from "@/components/NotificationPolicyCard";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { api, errorMessage, type BrandingSettings, type Theme } from "@/lib/api";
import { applyBranding, DEFAULT_PRODUCT_NAME, isHexColor, safeLogoUrl } from "@/lib/branding";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const valid = isHexColor(value);
  return (
    <Field label={label} hint={valid ? undefined : "Use o formato #RRGGBB."}>
      <div className="flex gap-2">
        <input
          type="color"
          value={valid && value.length === 7 ? value : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-line bg-surface-2 p-1"
          aria-label={`${label} (seletor)`}
        />
        <Input value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" maxLength={7} />
      </div>
    </Field>
  );
}

const HEADER = <PageHeader title="White label" description="Nome, logotipo e cores desta instalação. As alterações aparecem em tempo real como pré-visualização." />;

export default function WhiteLabelPage() {
  const { session } = useSession();
  const { data, error, loading, reload } = useAsync(() => api.getBranding());
  return (
    <>
      {data ? (
        <BrandingEditor initial={{ ...data, logo_url: data.logo_url ?? null }} />
      ) : (
        <>
          {HEADER}
          <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : null}</Card>
        </>
      )}
      <DomainsCard timeZone={session.tenant.timezone} />
      <NotificationPolicyCard />
    </>
  );
}

function BrandingEditor({ initial }: { initial: BrandingSettings }) {
  const { session, updateBranding } = useSession();
  const [base, setBase] = useState<BrandingSettings>(initial);
  const [form, setForm] = useState<BrandingSettings>(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const committed = useRef(session.tenant.branding);

  // Live preview: apply the form to the whole app as the user edits.
  useEffect(() => {
    applyBranding(form);
  }, [form]);

  // Leaving the page without saving restores the committed branding.
  useEffect(() => {
    const ref = committed;
    return () => applyBranding(ref.current);
  }, []);

  function set<K extends keyof BrandingSettings>(k: K, v: BrandingSettings[K]) {
    setSaved(null);
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!isHexColor(form.primary_color) || !isHexColor(form.accent_color)) {
      setSaveError("Cores devem estar no formato #RRGGBB.");
      return;
    }
    if (form.logo_url && !safeLogoUrl(form.logo_url)) {
      setSaveError("A URL do logotipo deve começar com https:// ou /.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload: BrandingSettings = { ...form, logo_url: form.logo_url?.trim() || null };
      const res = await api.putBranding(payload);
      const next = res && typeof res === "object" ? res : payload;
      committed.current = next;
      updateBranding(next);
      setForm(next);
      setBase(next);
      setSaved("Identidade visual salva e aplicada.");
    } catch (err) {
      setSaveError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    setForm({ ...base });
    setSaveError(null);
    setSaved(null);
  }

  const logo = safeLogoUrl(form.logo_url);
  const name = form.assistant_name || DEFAULT_PRODUCT_NAME;

  return (
    <>
      {HEADER}
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <Card title="Identidade">
          <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
            <Field label="Nome do assistente" hint={`Padrão do produto: ${DEFAULT_PRODUCT_NAME}`}>
              <Input value={form.assistant_name} onChange={(e) => set("assistant_name", e.target.value)} required maxLength={60} />
            </Field>
            <Field label="Nome da empresa">
              <Input value={form.company_name} onChange={(e) => set("company_name", e.target.value)} required maxLength={120} />
            </Field>
            <Field label="URL do logotipo (opcional)" className="sm:col-span-2" hint="https://… ou caminho relativo. Deixe vazio para usar a inicial.">
              <Input value={form.logo_url ?? ""} onChange={(e) => set("logo_url", e.target.value || null)} placeholder="https://" />
            </Field>
            <ColorField label="Cor primária" value={form.primary_color} onChange={(v) => set("primary_color", v)} />
            <ColorField label="Cor de destaque" value={form.accent_color} onChange={(v) => set("accent_color", v)} />
            <Field label="Tema">
              <Select value={form.theme} onChange={(e) => set("theme", e.target.value as Theme)}>
                <option value="dark">Escuro</option>
                <option value="light">Claro</option>
              </Select>
            </Field>
            <Field label="Idioma (locale)">
              <Input value={form.locale} onChange={(e) => set("locale", e.target.value)} placeholder="pt-BR" />
            </Field>
            <Field label="Fuso horário" className="sm:col-span-2" hint="Identificador IANA, ex.: America/Sao_Paulo">
              <Input value={form.timezone} onChange={(e) => set("timezone", e.target.value)} placeholder="America/Sao_Paulo" />
            </Field>
            <div className="space-y-2 sm:col-span-2">
              <InlineError message={saveError} />
              <InlineSuccess message={saved} />
              <div className="flex gap-2">
                <Button type="submit" variant="primary" loading={saving}>Salvar</Button>
                <Button type="button" variant="ghost" onClick={discard} disabled={saving}>Descartar alterações</Button>
              </div>
            </div>
          </form>
        </Card>

        <Card title="Pré-visualização">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 rounded-md border border-line bg-surface-2 p-3">
              {logo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logo} alt="" className="h-8 w-8 rounded-md object-contain" />
              ) : (
                <div className="flex h-8 w-8 items-center justify-center rounded-md bg-brand text-sm font-bold text-brand-fg">{name.slice(0, 1).toUpperCase()}</div>
              )}
              <div className="min-w-0 leading-tight">
                <div className="truncate text-sm font-semibold">{name}</div>
                <div className="truncate text-xs text-subtle">{form.company_name}</div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="primary" size="sm">Ação primária</Button>
              <Button type="button" size="sm">Secundária</Button>
            </div>
            <p className="text-sm text-muted">
              Links e destaques usam a <span className="font-medium text-accent">cor de destaque</span>.
            </p>
          </div>
        </Card>
      </div>
    </>
  );
}
