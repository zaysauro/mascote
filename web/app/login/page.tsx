"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/Button";
import { Field, Input } from "@/components/Input";
import { InlineError } from "@/components/States";
import { api, ApiError, errorMessage, type Branding } from "@/lib/api";
import { applyBranding, DEFAULT_PRODUCT_NAME, safeLogoUrl } from "@/lib/branding";

const SLUG_KEY = "muse:last_tenant_slug";

export default function LoginPage() {
  const router = useRouter();
  const [slug, setSlug] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [branding, setBranding] = useState<Branding | null>(null);
  const [brandingState, setBrandingState] = useState<"idle" | "loading" | "notfound" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const lastFetched = useRef<string>("");

  async function loadBranding(value: string) {
    const s = value.trim().toLowerCase();
    if (!s || s === lastFetched.current) return;
    lastFetched.current = s;
    setBrandingState("loading");
    try {
      const b = await api.publicBranding(s);
      setBranding(b);
      setBrandingState("idle");
      applyBranding(b);
    } catch (e) {
      setBranding(null);
      applyBranding(null);
      setBrandingState(e instanceof ApiError && e.status === 404 ? "notfound" : "error");
    }
  }

  useEffect(() => {
    applyBranding(null);
    const saved = typeof window !== "undefined" ? window.localStorage.getItem(SLUG_KEY) : null;
    if (saved) {
      // Restoring from localStorage (external store) after hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSlug(saved);
      void loadBranding(saved);
    }
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const s = slug.trim().toLowerCase();
    try {
      const session = await api.login(s, email.trim(), password);
      window.localStorage.setItem(SLUG_KEY, s);
      applyBranding(session.tenant.branding);
      router.replace("/");
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? "Credenciais inválidas. Verifique empresa, e-mail e senha."
          : err instanceof ApiError && err.status === 429
            ? "Muitas tentativas. Aguarde alguns instantes e tente novamente."
            : errorMessage(err),
      );
      setSubmitting(false);
    }
  }

  const name = branding?.assistant_name || DEFAULT_PRODUCT_NAME;
  const logo = safeLogoUrl(branding?.logo_url);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[720px] -translate-x-1/2 rounded-full opacity-20 blur-3xl"
        style={{ background: "radial-gradient(closest-side, var(--brand), transparent)" }}
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} alt="" className="mb-4 h-12 w-12 rounded-xl object-contain" />
          ) : (
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-brand text-lg font-bold text-brand-fg">
              {name.slice(0, 1).toUpperCase()}
            </div>
          )}
          <h1 className="text-xl font-semibold tracking-tight">{name}</h1>
          <p className="mt-1 text-sm text-muted">
            {branding?.company_name ? `Acesso de ${branding.company_name}` : "Entre com a conta da sua empresa"}
          </p>
        </div>

        <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-line bg-surface p-6 shadow-2xl shadow-black/20">
          <Field
            label="Empresa"
            hint={
              brandingState === "loading"
                ? "Buscando empresa…"
                : brandingState === "notfound"
                  ? "Empresa não encontrada."
                  : brandingState === "error"
                    ? "Não foi possível carregar a identidade visual."
                    : "Identificador da sua empresa (slug)."
            }
          >
            <Input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              onBlur={(e) => loadBranding(e.target.value)}
              placeholder="minha-empresa"
              autoComplete="organization"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
          </Field>
          <Field label="E-mail">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Senha">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          <InlineError message={error} />
          <Button type="submit" variant="primary" className="w-full" loading={submitting}>
            Entrar
          </Button>
        </form>
        <p className="mt-6 text-center text-xs text-subtle">Plataforma {DEFAULT_PRODUCT_NAME}</p>
      </div>
    </div>
  );
}
