"use client";

import { useState } from "react";
import { absoluteInviteUrl } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import { Button } from "./Button";
import { Icon } from "./Icon";

export function CopyButton({ text, label, size = "sm" }: { text: string; label: string; size?: "sm" | "md" }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("ok");
    } catch {
      setState("fail");
    }
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <Button type="button" size={size} onClick={copy} aria-label={label} title={label}>
      {state === "ok" ? "Copiado" : state === "fail" ? "Copie manualmente" : "Copiar"}
    </Button>
  );
}

/** A value shown in monospace with a copy button beside it. */
export function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted">{label}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-xs text-fg">{value}</code>
        <CopyButton text={value} label={`Copiar ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

/**
 * Shows a freshly issued invite link exactly once. It lives only in component
 * state: closing the box discards it (a new link can be generated later).
 */
export function InviteLinkBox({ title = "Link de convite", path, expiresAt, who, onClose, timeZone }: {
  title?: string;
  path: string;
  expiresAt?: string | null;
  who?: string;
  onClose: () => void;
  timeZone?: string;
}) {
  const url = absoluteInviteUrl(path);
  return (
    <section className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4" aria-labelledby="invite-link-title" role="status">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <h2 id="invite-link-title" className="text-sm font-medium text-fg">
              {title}
              {who ? ` · ${who}` : ""}
            </h2>
            <p className="mt-0.5 text-xs text-amber-400">
              Nenhum e-mail foi enviado. Copie este link agora e envie à pessoa por um canal seguro — ele não será exibido novamente.
            </p>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Fechar" className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-fg">
          <Icon name="x" />
        </button>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-xs text-fg">{url}</code>
        <CopyButton text={url} label="Copiar link de convite" />
      </div>
      <p className="mt-2 text-xs text-subtle">
        Funciona uma única vez{expiresAt ? ` e expira em ${fmtDateTime(expiresAt, timeZone)}` : " e expira em 72 horas"}. Se expirar, gere um novo convite.
      </p>
    </section>
  );
}
