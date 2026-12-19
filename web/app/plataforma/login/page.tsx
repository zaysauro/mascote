"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/Button";
import { Field, Input } from "@/components/Input";
import { applyConsoleLook, ConsoleBadge, PLATFORM_TITLE } from "@/components/PlatformShell";
import { InlineError } from "@/components/States";
import { ApiError, errorMessage, platformApi } from "@/lib/api";

export default function PlatformLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    applyConsoleLook();
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await platformApi.login(email.trim(), password, needsCode ? code.trim() : undefined);
      router.replace("/plataforma");
    } catch (err) {
      if (err instanceof ApiError && err.mfaRequired) {
        setNeedsCode(true);
        setSubmitting(false);
        return;
      }
      setError(
        err instanceof ApiError && err.status === 401 && needsCode
          ? "Código de verificação inválido ou já utilizado. Aguarde o próximo código."
          : err instanceof ApiError && err.status === 403
            ? errorMessage(err)
            : err instanceof ApiError && err.status === 401
          ? "Credenciais de operador inválidas."
          : err instanceof ApiError && err.status === 429
            ? "Muitas tentativas. Aguarde alguns instantes e tente novamente."
            : errorMessage(err),
      );
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[720px] -translate-x-1/2 rounded-full opacity-15 blur-3xl"
        style={{ background: "radial-gradient(closest-side, var(--brand), transparent)" }}
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-400">
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
          </div>
          <ConsoleBadge />
          <h1 className="mt-3 text-xl font-semibold tracking-tight">{PLATFORM_TITLE}</h1>
          <p className="mt-1 text-sm text-muted">Acesso restrito aos operadores da instalação Mascote.</p>
        </div>

        <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-amber-500/20 bg-surface p-6 shadow-2xl shadow-black/20">
          <Field label="E-mail do operador">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Senha">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          {needsCode && (
            <Field label="Código de verificação" hint="Os 6 dígitos do seu aplicativo autenticador.">
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                autoFocus
                required
              />
            </Field>
          )}
          <InlineError message={error} />
          <Button type="submit" variant="primary" className="w-full" loading={submitting}>
            Entrar no console
          </Button>
        </form>
        <p className="mt-6 text-center text-xs text-subtle">
          É usuário de uma empresa?{" "}
          <Link href="/login" className="text-muted underline-offset-4 hover:text-fg hover:underline">
            Entrar no painel da empresa
          </Link>
        </p>
      </div>
    </div>
  );
}
