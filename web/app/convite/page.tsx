"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/Button";
import { Icon } from "@/components/Icon";
import { Field, Input } from "@/components/Input";
import { InlineError, Loading } from "@/components/States";
import { api, ApiError, errorMessage, type PublicInvite } from "@/lib/api";
import { applyBranding, DEFAULT_PRODUCT_NAME, safeLogoUrl } from "@/lib/branding";
import { fmtDateTime } from "@/lib/format";

const MIN = 10;
const MAX = 200;

function Frame({ invite, children }: { invite?: PublicInvite | null; children: ReactNode }) {
  const name = invite?.assistant_name || DEFAULT_PRODUCT_NAME;
  const logo = safeLogoUrl(invite?.logo_url);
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
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-brand text-lg font-bold text-brand-fg">{name.slice(0, 1).toUpperCase()}</div>
          )}
          <h1 className="text-xl font-semibold tracking-tight">{name}</h1>
          {invite?.company_name && <p className="mt-1 text-sm text-muted">Convite de {invite.company_name}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}

export default function InvitePage() {
  // The token travels in the URL fragment (/convite#<token>): browsers never send it to any server,
  // so it cannot end up in proxy or access logs. null = not read yet.
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setToken(decodeURIComponent(window.location.hash.replace(/^#/, "")).trim());
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const [invite, setInvite] = useState<PublicInvite | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "invalid" | "error" | "done">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slug, setSlug] = useState<string | null>(null);

  useEffect(() => {
    applyBranding(null);
    if (!token) return;
    let alive = true;
    api
      .publicInvite(token)
      .then((inv) => {
        if (!alive) return;
        setInvite(inv);
        applyBranding({ assistant_name: inv.assistant_name, primary_color: inv.primary_color, accent_color: inv.accent_color, theme: "dark" });
        setState("ready");
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && (e.status === 404 || e.status === 410)) setState("invalid");
        else {
          setLoadError(errorMessage(e));
          setState("error");
        }
      });
    return () => {
      alive = false;
    };
  }, [token, attempt]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN) {
      setError(`A senha deve ter pelo menos ${MIN} caracteres.`);
      return;
    }
    if (password !== confirm) {
      setError("As senhas não conferem.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.acceptInvite(token ?? "", password);
      setSlug(res?.tenant_slug ?? null);
      setPassword("");
      setConfirm("");
      setState("done");
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) setState("invalid");
      else setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (token === "" || state === "invalid") {
    return (
      <Frame invite={invite}>
        <div className="rounded-xl border border-line bg-surface p-6 text-center" role="alert">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-400">
            <Icon name="alert" className="h-5 w-5" />
          </div>
          <h2 className="text-sm font-medium text-fg">Convite inválido ou expirado</h2>
          <p className="mt-1 text-sm text-muted">
            Este link não é mais válido: ele pode ter expirado (convites valem 72 horas), já ter sido usado ou estar incompleto. Peça um novo convite ao
            administrador da sua empresa.
          </p>
          <Link href="/login" className="mt-4 inline-block text-sm text-accent underline-offset-4 hover:underline">
            Ir para o login
          </Link>
        </div>
      </Frame>
    );
  }

  if (state === "loading") {
    return (
      <Frame>
        <Loading label="Carregando convite…" />
      </Frame>
    );
  }

  if (state === "error") {
    return (
      <Frame>
        <div className="space-y-3 rounded-xl border border-line bg-surface p-6 text-center">
          <InlineError message={loadError ?? "Não foi possível carregar o convite."} />
          <Button
            onClick={() => {
              setState("loading");
              setAttempt((a) => a + 1);
            }}
          >
            Tentar novamente
          </Button>
        </div>
      </Frame>
    );
  }

  if (state === "done") {
    const href = slug ? `/login?empresa=${encodeURIComponent(slug)}` : "/login";
    return (
      <Frame invite={invite}>
        <div className="rounded-xl border border-line bg-surface p-6 text-center" role="status">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <Icon name="check" className="h-5 w-5" />
          </div>
          <h2 className="text-sm font-medium text-fg">Conta ativada</h2>
          <p className="mt-1 text-sm text-muted">Sua senha foi definida. Entre com seu e-mail e a nova senha.</p>
          <Link href={href} className="mt-4 inline-flex h-9 w-full items-center justify-center rounded-md bg-brand px-3.5 text-sm font-medium text-brand-fg hover:brightness-110">
            Ir para o login
          </Link>
        </div>
      </Frame>
    );
  }

  return (
    <Frame invite={invite}>
      <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-line bg-surface p-6 shadow-2xl shadow-black/20" noValidate>
        <div>
          <h2 className="text-sm font-medium text-fg">Ative sua conta</h2>
          <p className="mt-0.5 text-xs text-subtle">
            Defina uma senha para acessar.{invite?.expires_at ? ` Este convite expira em ${fmtDateTime(invite.expires_at)}.` : ""}
          </p>
        </div>
        <Field label="Nome">
          <Input value={invite?.name ?? ""} readOnly disabled />
        </Field>
        <Field label="E-mail">
          <Input type="email" value={invite?.email ?? ""} readOnly disabled autoComplete="username" />
        </Field>
        <Field label="Nova senha" hint={`Mínimo de ${MIN} caracteres.`}>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={MIN}
            maxLength={MAX}
            autoComplete="new-password"
            required
            autoFocus
          />
        </Field>
        <Field label="Confirme a senha">
          <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} maxLength={MAX} autoComplete="new-password" required />
        </Field>
        <InlineError message={error} />
        <Button type="submit" variant="primary" className="w-full" loading={submitting}>
          Definir senha e ativar
        </Button>
      </form>
    </Frame>
  );
}
