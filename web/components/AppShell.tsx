"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, errorMessage, NOTIFICATIONS_CHANGED_EVENT, UNAUTHORIZED_EVENT, type Branding, type Session } from "@/lib/api";
import { applyBranding, DEFAULT_PRODUCT_NAME, safeLogoUrl } from "@/lib/branding";
import { MODULES, moduleFor, type ModuleDef } from "@/lib/modules";
import { SessionContext, type SessionContextValue } from "@/lib/session";
import { Icon } from "./Icon";
import { ErrorState, Loading } from "./States";
import { EmptyState } from "./EmptyState";

function BrandMark({ branding }: { branding: Branding }) {
  const logo = safeLogoUrl(branding.logo_url);
  const name = branding.assistant_name || DEFAULT_PRODUCT_NAME;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} alt="" className="h-7 w-7 shrink-0 rounded-md object-contain" />
      ) : (
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand text-xs font-bold text-brand-fg">
          {name.slice(0, 1).toUpperCase()}
        </div>
      )}
      <div className="min-w-0 leading-tight">
        <div className="truncate text-sm font-semibold text-fg">{name}</div>
        {branding.company_name && <div className="truncate text-[11px] text-subtle">{branding.company_name}</div>}
      </div>
    </div>
  );
}

const UNREAD_POLL_MS = 30000;

function NavList({ modules, pathname, onNavigate, badges = {} }: { modules: ModuleDef[]; pathname: string; onNavigate?: () => void; badges?: Record<string, number> }) {
  const groups = Array.from(new Set(modules.map((m) => m.group)));
  return (
    <nav className="space-y-5">
      {groups.map((g) => (
        <div key={g}>
          <div className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-wider text-subtle">{g}</div>
          <ul className="space-y-0.5">
            {modules
              .filter((m) => m.group === g)
              .map((m) => {
                const active = m.href === "/" ? pathname === "/" : pathname === m.href || pathname.startsWith(m.href + "/");
                const badge = badges[m.href] ?? 0;
                return (
                  <li key={m.href}>
                    <Link
                      href={m.href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      className={`relative flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors ${
                        active ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"
                      }`}
                    >
                      {active && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-brand" />}
                      <Icon name={m.icon} className={`h-4 w-4 ${active ? "text-brand" : ""}`} />
                      <span className="flex-1">{m.label}</span>
                      {badge > 0 && (
                        <span
                          className="min-w-[1.25rem] rounded-full bg-brand px-1.5 text-center text-[10px] font-semibold leading-[1.125rem] text-brand-fg tabular-nums"
                          aria-label={`${badge} não lida(s)`}
                        >
                          {badge > 99 ? "99+" : badge}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    api
      .me()
      .then((s) => {
        if (!alive) return;
        setSession(s);
        applyBranding(s.tenant.branding);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 401) router.replace("/login");
        else setError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [router, attempt]);

  useEffect(() => {
    const onUnauthorized = () => router.replace("/login");
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [router]);

  // Unread notifications badge: refreshed every 30 s and when a page reports changes; failures are silent.
  const [unread, setUnread] = useState(0);
  const loggedIn = !!session;
  useEffect(() => {
    if (!loggedIn) return;
    let alive = true;
    const load = () => {
      api
        .unreadCount()
        .then((r) => {
          if (alive) setUnread(typeof r?.count === "number" ? r.count : 0);
        })
        .catch(() => {
          /* fail silently: the badge is a hint, not data the user relies on */
        });
    };
    load();
    const timer = setInterval(load, UNREAD_POLL_MS);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
    };
  }, [loggedIn]);

  const logout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await api.logout();
    } catch {
      /* session may already be gone; go to login regardless */
    }
    router.replace("/login");
  }, [router]);

  const ctx = useMemo<SessionContextValue | null>(() => {
    if (!session) return null;
    const perms = new Set(session.user.permissions);
    return {
      session,
      can: (p) => perms.has(p),
      canAny: (ps) => ps.length === 0 || ps.some((p) => perms.has(p)),
      updateBranding: (b) => {
        setSession((s) =>
          s
            ? {
                ...s,
                tenant: {
                  ...s.tenant,
                  locale: b.locale ?? s.tenant.locale,
                  timezone: b.timezone ?? s.tenant.timezone,
                  branding: {
                    assistant_name: b.assistant_name,
                    company_name: b.company_name,
                    logo_url: b.logo_url,
                    primary_color: b.primary_color,
                    accent_color: b.accent_color,
                    theme: b.theme,
                  },
                },
              }
            : s,
        );
        applyBranding(b);
      },
    };
  }, [session]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <ErrorState message={error} onRetry={() => {
            setError(null);
            setAttempt((a) => a + 1);
          }} />
      </div>
    );
  }
  if (!ctx || !session) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loading label="Carregando sessão…" />
      </div>
    );
  }

  const visible = MODULES.filter((m) => ctx.canAny(m.anyOf));
  const badges: Record<string, number> = { "/notificacoes": unread };
  const current = moduleFor(pathname);
  const allowed = !current || ctx.canAny(current.anyOf);
  const { user, tenant } = session;

  const userBlock = (
    <div className="flex items-center gap-2.5 border-t border-line p-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-3 text-xs font-medium text-fg">
        {user.name
          .split(/\s+/)
          .slice(0, 2)
          .map((p) => p[0]?.toUpperCase())
          .join("")}
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-sm text-fg">{user.name}</div>
        <div className="truncate text-[11px] text-subtle">{tenant.name}</div>
      </div>
      <button
        onClick={logout}
        disabled={loggingOut}
        title="Sair"
        aria-label="Sair"
        className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
      >
        <Icon name="logout" />
      </button>
    </div>
  );

  return (
    <SessionContext.Provider value={ctx}>
      <div className="flex min-h-screen">
        {/* Desktop sidebar */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-surface md:flex">
          <div className="flex h-14 items-center border-b border-line px-4">
            <BrandMark branding={tenant.branding} />
          </div>
          <div className="flex-1 overflow-y-auto px-2 py-4">
            <NavList modules={visible} pathname={pathname} badges={badges} />
          </div>
          {userBlock}
        </aside>

        {/* Mobile top bar */}
        <header className="fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur md:hidden">
          <BrandMark branding={tenant.branding} />
          <button onClick={() => setDrawer(true)} aria-label="Abrir menu" className="rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg">
            <Icon name="menu" className="h-5 w-5" />
          </button>
        </header>

        {/* Mobile drawer */}
        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true">
            <div className="absolute inset-0 bg-black/60" onClick={() => setDrawer(false)} />
            <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-line bg-surface">
              <div className="flex h-14 items-center justify-between border-b border-line px-4">
                <BrandMark branding={tenant.branding} />
                <button onClick={() => setDrawer(false)} aria-label="Fechar menu" className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg">
                  <Icon name="x" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-2 py-4">
                <NavList modules={visible} pathname={pathname} onNavigate={() => setDrawer(false)} badges={badges} />
              </div>
              {userBlock}
            </div>
          </div>
        )}

        <main className="min-w-0 flex-1 pt-14 md:pl-60 md:pt-0">
          <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {allowed ? (
              children
            ) : (
              <EmptyState icon="lock" title="Acesso restrito" description="Seu perfil não tem permissão para acessar este módulo. Fale com um administrador." />
            )}
          </div>
        </main>
      </div>
    </SessionContext.Provider>
  );
}
