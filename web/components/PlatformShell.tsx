"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, errorMessage, PLATFORM_UNAUTHORIZED_EVENT, platformApi, type PlatformOperator } from "@/lib/api";
import { applyBranding } from "@/lib/branding";
import { Icon } from "./Icon";
import { ErrorState, Loading } from "./States";

const OperatorContext = createContext<PlatformOperator | null>(null);

export function useOperator(): PlatformOperator {
  const op = useContext(OperatorContext);
  if (!op) throw new Error("useOperator must be used inside the platform shell");
  return op;
}

export const PLATFORM_TITLE = "Console da plataforma";

export function ConsoleBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-amber-400">
      <Icon name="shield" className="h-3 w-3" />
      Operador
    </span>
  );
}

/** Applies the fixed console look (independent of any tenant branding). */
export function applyConsoleLook() {
  applyBranding({ primary_color: "#f59e0b", accent_color: "#fbbf24", theme: "dark" });
  document.title = `${PLATFORM_TITLE} · Mascote`;
}

const NAV = [
  { href: "/plataforma", label: "Empresas", icon: "building" as const },
  { href: "/plataforma/nova-empresa", label: "Nova empresa", icon: "plus" as const },
  { href: "/plataforma/auditoria", label: "Auditoria", icon: "list" as const },
];

/** Minimal shell for the platform console. Never uses the tenant session. */
export function PlatformShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [operator, setOperator] = useState<PlatformOperator | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    applyConsoleLook();
  }, [pathname]);

  useEffect(() => {
    let alive = true;
    platformApi
      .me()
      .then((op) => {
        if (alive) setOperator(op);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 401) router.replace("/plataforma/login");
        else setError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [router, attempt]);

  useEffect(() => {
    const on401 = () => router.replace("/plataforma/login");
    window.addEventListener(PLATFORM_UNAUTHORIZED_EVENT, on401);
    return () => window.removeEventListener(PLATFORM_UNAUTHORIZED_EVENT, on401);
  }, [router]);

  async function logout() {
    setLeaving(true);
    try {
      await platformApi.logout();
    } catch {
      /* the cookie may already be gone; go to login anyway */
    }
    router.replace("/plataforma/login");
  }

  if (!operator) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        {error ? (
          <ErrorState
            message={error}
            onRetry={() => {
              setError(null);
              setAttempt((a) => a + 1);
            }}
          />
        ) : (
          <Loading label="Verificando acesso de operador…" />
        )}
      </div>
    );
  }

  return (
    <OperatorContext.Provider value={operator}>
      <div className="min-h-screen">
        <header className="sticky top-0 z-30 border-b border-amber-500/20 bg-surface/95 backdrop-blur">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
            <Link href="/plataforma" className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-brand text-xs font-bold text-brand-fg">M</div>
              <div className="leading-tight">
                <div className="text-sm font-semibold text-fg">{PLATFORM_TITLE}</div>
                <div className="text-[11px] text-subtle">Mascote</div>
              </div>
            </Link>
            <ConsoleBadge />
            <nav aria-label="Console" className="order-last flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto">
              {NAV.map((n) => {
                const active = n.href === "/plataforma" ? pathname === n.href : pathname.startsWith(n.href);
                return (
                  <Link
                    key={n.href}
                    href={n.href}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm transition-colors ${
                      active ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"
                    }`}
                  >
                    <Icon name={n.icon} className={`h-4 w-4 ${active ? "text-brand" : ""}`} />
                    {n.label}
                  </Link>
                );
              })}
            </nav>
            <div className="ml-auto flex items-center gap-3">
              <div className="hidden text-right leading-tight sm:block">
                <div className="text-sm text-fg">{operator.name}</div>
                <div className="text-[11px] text-subtle">{operator.email}</div>
              </div>
              <button
                type="button"
                onClick={logout}
                disabled={leaving}
                className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50"
              >
                <Icon name="logout" className="h-4 w-4" />
                Sair
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
      </div>
    </OperatorContext.Provider>
  );
}
