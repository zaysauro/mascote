"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Onboarding, type OnboardingStep } from "@/lib/api";
import { Badge } from "./Badge";
import { Card } from "./Card";
import { Icon } from "./Icon";
import { ErrorState, Loading } from "./States";

export function requiredProgress(o: Onboarding) {
  const steps = Array.isArray(o.steps) ? o.steps : [];
  const required = steps.filter((s) => !s.optional);
  return { done: required.filter((s) => s.done).length, total: required.length };
}

function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="text-muted">{label}</span>
        <span className="tabular-nums text-subtle">{pct}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={label}>
        <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function StepRow({ step, compact }: { step: OnboardingStep; compact?: boolean }) {
  const internal = !!step.href && step.href.startsWith("/") && !step.href.startsWith("//");
  const body = (
    <>
      <span
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
          step.done ? "border-transparent bg-emerald-500/15 text-emerald-400" : "border-line-strong text-transparent"
        }`}
        aria-hidden
      >
        <Icon name="check" className="h-3 w-3" strokeWidth={2.5} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`flex flex-wrap items-center gap-1.5 text-sm ${step.done ? "text-muted line-through decoration-line-strong" : "text-fg"}`}>
          {step.label}
          {step.optional && <Badge>Opcional</Badge>}
        </span>
        {!compact && step.description && <span className="mt-0.5 block text-xs text-subtle">{step.description}</span>}
      </span>
      <span className="sr-only">{step.done ? "Concluída" : "Pendente"}</span>
      {internal && !step.done && <Icon name="arrowRight" className="mt-1 h-3.5 w-3.5 shrink-0 text-subtle" />}
    </>
  );
  const cls = "flex items-start gap-3 rounded-md px-2 py-2";
  return (
    <li>
      {internal && !step.done ? (
        <Link href={step.href!} className={`${cls} transition-colors hover:bg-surface-2`}>
          {body}
        </Link>
      ) : (
        <div className={cls}>{body}</div>
      )}
    </li>
  );
}

function useOnboarding(enabled: boolean) {
  const [data, setData] = useState<Onboarding | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "forbidden" | "error">(enabled ? "loading" : "forbidden");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api
      .onboarding()
      .then((o) => {
        if (!alive) return;
        if (o && Array.isArray(o.steps)) {
          setData(o);
          setState("ok");
        } else {
          setState("forbidden");
        }
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setState("forbidden");
        else {
          setError(errorMessage(e));
          setState("error");
        }
      });
    return () => {
      alive = false;
    };
  }, [enabled, tick]);
  return { data, state, error, reload: () => (setState("loading"), setTick((t) => t + 1)) };
}

/** Compact checklist for the Overview. Renders nothing on 403/errors or once all required steps are done. */
export function OnboardingChecklist({ enabled = true }: { enabled?: boolean }) {
  const { data, state } = useOnboarding(enabled);
  if (state !== "ok" || !data) return null;
  const { done, total } = requiredProgress(data);
  if (total === 0 || done >= total) return null;
  const pending = data.steps.filter((s) => !s.done && !s.optional);
  return (
    <Card
      className="mb-4 border-[color-mix(in_srgb,var(--brand)_35%,var(--line))]"
      title="Primeiros passos"
      description={`${done} de ${total} etapas essenciais concluídas`}
      actions={
        <Link href="/primeiros-passos" className="text-xs text-accent underline-offset-4 hover:underline">
          Ver todas
        </Link>
      }
    >
      <ProgressBar done={done} total={total} label="Configuração da empresa" />
      <ul className="mt-3 grid gap-x-4 sm:grid-cols-2">
        {pending.slice(0, 6).map((s) => (
          <StepRow key={s.key} step={s} compact />
        ))}
      </ul>
    </Card>
  );
}

/** Full checklist for /primeiros-passos. */
export function OnboardingFull() {
  const { data, state, error, reload } = useOnboarding(true);
  if (state === "loading") return <Card><Loading /></Card>;
  if (state === "forbidden")
    return (
      <Card>
        <ErrorState message="Você não tem permissão para ver os primeiros passos desta empresa." />
      </Card>
    );
  if (state === "error" || !data) return <Card><ErrorState message={error ?? "Não foi possível carregar."} onRetry={reload} /></Card>;
  const req = requiredProgress(data);
  const allDone = req.total > 0 && req.done >= req.total;
  return (
    <div className="space-y-4">
      <Card>
        <ProgressBar
          done={typeof data.completed === "number" ? data.completed : data.steps.filter((s) => s.done).length}
          total={typeof data.total === "number" ? data.total : data.steps.length}
          label={`${data.completed ?? 0} de ${data.total ?? data.steps.length} etapas concluídas`}
        />
        {allDone && (
          <p className="mt-3 flex items-center gap-1.5 text-sm text-emerald-400">
            <Icon name="check" className="h-4 w-4" />
            Todas as etapas essenciais foram concluídas.
          </p>
        )}
      </Card>
      <Card bodyClassName="p-2">
        <ul className="divide-y divide-line">
          {data.steps.map((s) => (
            <StepRow key={s.key} step={s} />
          ))}
        </ul>
      </Card>
    </div>
  );
}
