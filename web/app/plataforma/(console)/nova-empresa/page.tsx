"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ChipsEditor } from "@/components/ChipsEditor";
import { CopyButton } from "@/components/Copy";
import { Field, Input, Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { InlineError } from "@/components/States";
import { absoluteInviteUrl, ApiError, errorMessage, platformApi, type PlatformTenantCreated } from "@/lib/api";
import { DEFAULT_PRODUCT_NAME, isHexColor, safeLogoUrl } from "@/lib/branding";
import { fmtDateTime } from "@/lib/format";

const STEPS = ["Empresa", "Identidade visual", "Estrutura", "Proprietário", "Revisão"] as const;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const TIMEZONES = [
  ["America/Sao_Paulo", "Brasília (America/Sao_Paulo)"],
  ["America/Manaus", "Amazonas (America/Manaus)"],
  ["America/Cuiaba", "Mato Grosso (America/Cuiaba)"],
  ["America/Belem", "Pará (America/Belem)"],
  ["America/Fortaleza", "Ceará (America/Fortaleza)"],
  ["America/Recife", "Pernambuco (America/Recife)"],
  ["America/Bahia", "Bahia (America/Bahia)"],
  ["America/Rio_Branco", "Acre (America/Rio_Branco)"],
  ["America/Noronha", "Fernando de Noronha (America/Noronha)"],
  ["America/Argentina/Buenos_Aires", "Buenos Aires"],
  ["America/Santiago", "Santiago"],
  ["America/Bogota", "Bogotá"],
  ["America/Mexico_City", "Cidade do México"],
  ["America/New_York", "Nova York"],
  ["Europe/Lisbon", "Lisboa"],
  ["UTC", "UTC"],
] as const;

const LOCALES = [
  ["pt-BR", "Português (Brasil)"],
  ["pt-PT", "Português (Portugal)"],
  ["es", "Español"],
  ["en-US", "English (US)"],
] as const;

function suggestSlug(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
}

interface FormState {
  name: string;
  slug: string;
  slugTouched: boolean;
  timezone: string;
  locale: string;
  assistant_name: string;
  primary_color: string;
  accent_color: string;
  logo_url: string;
  departments: string[];
  template: "padrao" | "vazio";
  owner_name: string;
  owner_email: string;
}

const INITIAL: FormState = {
  name: "",
  slug: "",
  slugTouched: false,
  timezone: "America/Sao_Paulo",
  locale: "pt-BR",
  assistant_name: DEFAULT_PRODUCT_NAME,
  primary_color: "#6366f1",
  accent_color: "#22d3ee",
  logo_url: "",
  departments: [],
  template: "padrao",
  owner_name: "",
  owner_email: "",
};

function validate(step: number, f: FormState): string | null {
  if (step === 0) {
    if (f.name.trim().length < 2) return "Informe o nome da empresa.";
    if (!SLUG_RE.test(f.slug)) return "O identificador deve ter 2–63 caracteres: letras minúsculas, números e hífens, começando com letra ou número.";
  }
  if (step === 1) {
    if (!f.assistant_name.trim()) return "Informe o nome do assistente.";
    if (!isHexColor(f.primary_color) || f.primary_color.length !== 7) return "Cor primária deve estar no formato #RRGGBB.";
    if (!isHexColor(f.accent_color) || f.accent_color.length !== 7) return "Cor de destaque deve estar no formato #RRGGBB.";
    if (f.logo_url.trim() && !safeLogoUrl(f.logo_url.trim())) return "A URL do logotipo deve começar com https:// ou /.";
  }
  if (step === 3) {
    if (f.owner_name.trim().length < 2) return "Informe o nome do proprietário.";
    if (!EMAIL_RE.test(f.owner_email.trim())) return "Informe um e-mail válido para o proprietário.";
  }
  return null;
}

function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const valid = isHexColor(value) && value.length === 7;
  return (
    <Field label={label} hint={valid ? undefined : "Use o formato #RRGGBB."}>
      <div className="flex gap-2">
        <input
          type="color"
          value={valid ? value : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-line bg-surface-2 p-1"
          aria-label={`${label} (seletor)`}
        />
        <Input value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" maxLength={7} />
      </div>
    </Field>
  );
}

function BrandPreview({ f }: { f: FormState }) {
  const primary = isHexColor(f.primary_color) ? f.primary_color : "#6366f1";
  const accent = isHexColor(f.accent_color) ? f.accent_color : "#22d3ee";
  const logo = safeLogoUrl(f.logo_url.trim());
  const name = f.assistant_name.trim() || DEFAULT_PRODUCT_NAME;
  return (
    <div className="space-y-3 rounded-lg border border-line bg-surface-2 p-4" aria-label="Pré-visualização da identidade visual">
      <div className="flex items-center gap-2.5">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt="" className="h-8 w-8 rounded-md object-contain" />
        ) : (
          <div className="flex h-8 w-8 items-center justify-center rounded-md text-sm font-bold text-white" style={{ background: primary }}>
            {name.slice(0, 1).toUpperCase()}
          </div>
        )}
        <div className="min-w-0 leading-tight">
          <div className="truncate text-sm font-semibold">{name}</div>
          <div className="truncate text-xs text-subtle">{f.name || "Nome da empresa"}</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md px-3 py-1.5 text-xs font-medium text-white" style={{ background: primary }}>
          Ação primária
        </span>
        <span className="text-xs font-medium" style={{ color: accent }}>
          Link de destaque
        </span>
      </div>
    </div>
  );
}

export default function NewTenantPage() {
  const [step, setStep] = useState(0);
  const [f, setF] = useState<FormState>(INITIAL);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<PlatformTenantCreated | null>(null);

  function set<K extends keyof FormState>(k: K, v: FormState[K]) {
    setError(null);
    setF((prev) => ({ ...prev, [k]: v }));
  }

  function next(e?: FormEvent) {
    e?.preventDefault();
    const err = validate(step, f);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function submit() {
    for (let i = 0; i < STEPS.length - 1; i++) {
      const err = validate(i, f);
      if (err) {
        setStep(i);
        setError(err);
        return;
      }
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await platformApi.createTenant({
        name: f.name.trim(),
        slug: f.slug,
        locale: f.locale,
        timezone: f.timezone,
        branding: {
          assistant_name: f.assistant_name.trim(),
          primary_color: f.primary_color,
          accent_color: f.accent_color,
          ...(f.logo_url.trim() ? { logo_url: f.logo_url.trim() } : {}),
        },
        departments: f.departments,
        template: f.template,
        owner: { name: f.owner_name.trim(), email: f.owner_email.trim() },
      });
      setCreated(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setStep(0);
        setError(`O identificador "${f.slug}" já está em uso. Escolha outro.`);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (created) {
    const url = created.owner_invite_url ? absoluteInviteUrl(created.owner_invite_url) : null;
    return (
      <>
        <PageHeader title="Empresa criada" description={`${created.tenant?.name ?? f.name} (${created.tenant?.slug ?? f.slug}) está pronta.`} />
        <Card className="max-w-2xl" title="Convite do proprietário" description={`Para ${f.owner_name.trim()} · ${f.owner_email.trim()}`}>
          {url ? (
            <div className="space-y-3">
              <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-300" role="status">
                <strong className="font-semibold">Nenhum e-mail foi enviado.</strong> Copie o link abaixo agora e envie ao proprietário por um canal seguro.
                Ele é exibido apenas uma vez, funciona uma única vez e expira
                {created.invite_expires_at ? ` em ${fmtDateTime(created.invite_expires_at)}` : " em 72 horas"}.
              </div>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-xs text-fg">{url}</code>
                <CopyButton text={url} label="Copiar link de convite" />
              </div>
              <p className="text-xs text-subtle">
                Se o link expirar, gere um novo em Empresas → “Novo convite do proprietário”.
              </p>
            </div>
          ) : (
            <InlineError message="A empresa foi criada, mas o servidor não retornou o link de convite. Gere um novo convite na lista de empresas." />
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/plataforma" className="inline-flex h-9 items-center rounded-md bg-brand px-3.5 text-sm font-medium text-brand-fg hover:brightness-110">
              Ir para Empresas
            </Link>
            <Button
              onClick={() => {
                setCreated(null);
                setF(INITIAL);
                setStep(0);
              }}
            >
              Criar outra empresa
            </Button>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Nova empresa" description="Cadastre a empresa, a identidade visual, a estrutura inicial e o proprietário." />

      <ol className="mb-6 flex flex-wrap gap-2" aria-label="Etapas">
        {STEPS.map((s, i) => {
          const state = i < step ? "done" : i === step ? "current" : "todo";
          return (
            <li key={s}>
              <button
                type="button"
                onClick={() => i < step && setStep(i)}
                disabled={i >= step}
                aria-current={state === "current" ? "step" : undefined}
                className={`flex items-center gap-2 rounded-full border px-3 py-1 text-xs transition-colors ${
                  state === "current"
                    ? "border-brand bg-surface-3 text-fg"
                    : state === "done"
                      ? "border-line text-muted hover:bg-surface-2 hover:text-fg"
                      : "border-line text-subtle"
                } disabled:cursor-default`}
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-semibold ${
                    state === "todo" ? "bg-surface-3 text-subtle" : "bg-brand text-brand-fg"
                  }`}
                >
                  {state === "done" ? "✓" : i + 1}
                </span>
                {s}
              </button>
            </li>
          );
        })}
      </ol>

      <Card className="max-w-3xl" title={`${step + 1}. ${STEPS[step]}`}>
        <form onSubmit={step === STEPS.length - 1 ? (e) => (e.preventDefault(), void submit()) : next} className="space-y-4" noValidate>
          {step === 0 && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nome da empresa" className="sm:col-span-2">
                <Input
                  value={f.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setError(null);
                    setF((p) => ({ ...p, name, slug: p.slugTouched ? p.slug : suggestSlug(name) }));
                  }}
                  maxLength={120}
                  required
                  autoFocus
                />
              </Field>
              <Field label="Identificador (slug)" className="sm:col-span-2" hint="Usado no login e em /login?empresa=… · letras minúsculas, números e hífens.">
                <Input
                  value={f.slug}
                  onChange={(e) => {
                    setError(null);
                    setF((p) => ({ ...p, slug: e.target.value.toLowerCase(), slugTouched: true }));
                  }}
                  className="font-mono"
                  maxLength={63}
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              </Field>
              <Field label="Fuso horário">
                <Select value={f.timezone} onChange={(e) => set("timezone", e.target.value)}>
                  {TIMEZONES.map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Idioma">
                <Select value={f.locale} onChange={(e) => set("locale", e.target.value)}>
                  {LOCALES.map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </Select>
              </Field>
            </div>
          )}

          {step === 1 && (
            <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nome do assistente" className="sm:col-span-2" hint="Como o funcionário digital se apresenta para a empresa.">
                  <Input value={f.assistant_name} onChange={(e) => set("assistant_name", e.target.value)} maxLength={60} required autoFocus />
                </Field>
                <ColorInput label="Cor primária" value={f.primary_color} onChange={(v) => set("primary_color", v)} />
                <ColorInput label="Cor de destaque" value={f.accent_color} onChange={(v) => set("accent_color", v)} />
                <Field label="URL do logotipo (opcional)" className="sm:col-span-2" hint="https://… ou caminho relativo. Vazio usa a inicial do assistente.">
                  <Input value={f.logo_url} onChange={(e) => set("logo_url", e.target.value)} placeholder="https://" />
                </Field>
              </div>
              <BrandPreview f={f} />
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <span className="mb-1.5 block text-xs font-medium text-muted">Departamentos</span>
                <ChipsEditor
                  label="Departamentos"
                  values={f.departments}
                  onChange={(v) => set("departments", v)}
                  placeholder="Ex.: Comercial, Financeiro…"
                />
              </div>
              <fieldset>
                <legend className="mb-1.5 text-xs font-medium text-muted">Modelo inicial</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      ["padrao", "Padrão", "Cria um assistente executivo e um assistente gerente para cada departamento informado. Recomendado."],
                      ["vazio", "Vazio", "Não cria agentes. O proprietário configura tudo do zero em Agentes."],
                    ] as const
                  ).map(([v, l, d]) => (
                    <label
                      key={v}
                      className={`flex cursor-pointer gap-3 rounded-md border p-3 transition-colors ${
                        f.template === v ? "border-brand bg-surface-3" : "border-line hover:border-line-strong"
                      }`}
                    >
                      <input type="radio" name="template" value={v} checked={f.template === v} onChange={() => set("template", v)} className="mt-0.5 accent-[var(--brand)]" />
                      <span>
                        <span className="block text-sm font-medium text-fg">{l}</span>
                        <span className="mt-0.5 block text-xs text-muted">{d}</span>
                      </span>
                    </label>
                  ))}
                </div>
                {f.template === "padrao" && f.departments.length === 0 && (
                  <p className="mt-2 text-xs text-amber-400">Sem departamentos, apenas o assistente executivo será criado.</p>
                )}
              </fieldset>
            </div>
          )}

          {step === 3 && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nome do proprietário">
                <Input value={f.owner_name} onChange={(e) => set("owner_name", e.target.value)} maxLength={120} required autoFocus />
              </Field>
              <Field label="E-mail do proprietário">
                <Input type="email" value={f.owner_email} onChange={(e) => set("owner_email", e.target.value)} required autoComplete="off" />
              </Field>
              <p className="text-xs text-subtle sm:col-span-2">
                O proprietário recebe um link de convite (exibido ao final) para definir a própria senha. Nenhum e-mail é enviado automaticamente.
              </p>
            </div>
          )}

          {step === 4 && (
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              {(
                [
                  ["Empresa", f.name],
                  ["Identificador", <code key="s" className="font-mono">{f.slug}</code>],
                  ["Fuso horário", f.timezone],
                  ["Idioma", f.locale],
                  ["Assistente", f.assistant_name],
                  [
                    "Cores",
                    <span key="c" className="inline-flex items-center gap-2">
                      <span className="h-4 w-4 rounded border border-line" style={{ background: f.primary_color }} aria-hidden />
                      <code className="font-mono text-xs">{f.primary_color}</code>
                      <span className="h-4 w-4 rounded border border-line" style={{ background: f.accent_color }} aria-hidden />
                      <code className="font-mono text-xs">{f.accent_color}</code>
                    </span>,
                  ],
                  ["Logotipo", f.logo_url.trim() || "—"],
                  ["Modelo", f.template === "padrao" ? "Padrão (assistentes criados)" : "Vazio"],
                  [
                    "Departamentos",
                    f.departments.length ? (
                      <span key="d" className="flex flex-wrap gap-1">
                        {f.departments.map((d) => (
                          <Badge key={d}>{d}</Badge>
                        ))}
                      </span>
                    ) : (
                      "Nenhum"
                    ),
                  ],
                  ["Proprietário", `${f.owner_name} · ${f.owner_email}`],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-subtle">{k}</dt>
                  <dd className="mt-0.5 break-words text-fg">{v}</dd>
                </div>
              ))}
            </dl>
          )}

          <InlineError message={error} />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
            <Button type="button" variant="ghost" onClick={() => (setError(null), setStep((s) => Math.max(0, s - 1)))} disabled={step === 0 || submitting}>
              Voltar
            </Button>
            {step < STEPS.length - 1 ? (
              <Button type="submit" variant="primary">
                Continuar
              </Button>
            ) : (
              <Button type="submit" variant="primary" loading={submitting}>
                Criar empresa
              </Button>
            )}
          </div>
        </form>
      </Card>
    </>
  );
}
