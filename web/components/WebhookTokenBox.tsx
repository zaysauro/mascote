"use client";

import { useState } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Button type="button" size="sm" onClick={copy} aria-label={label}>
      {copied ? "Copiado" : "Copiar"}
    </Button>
  );
}

/**
 * Shows a freshly issued webhook token exactly once. The token lives only in
 * component state; closing the box discards it.
 */
export function WebhookTokenBox({ automationId, token, onClose }: { automationId: string; token: string; onClose: () => void }) {
  const path = `/api/hooks/${automationId}`;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const curl = `curl -X POST "${origin}${path}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Mascote-Hook-Token: TOKEN" \\\n  -d '{"status": "exemplo"}'`;
  return (
    <section className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4" aria-labelledby="webhook-token-title">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <h2 id="webhook-token-title" className="text-sm font-medium text-fg">
              Token do webhook
            </h2>
            <p className="mt-0.5 text-xs text-amber-400">
              Copie e guarde este token agora. Ele não será exibido novamente — se perder, gere um novo (o anterior deixa de funcionar).
            </p>
          </div>
        </div>
        <button onClick={onClose} aria-label="Fechar" className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-fg">
          <Icon name="x" />
        </button>
      </div>

      <div className="mt-3 space-y-3">
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Token</div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-xs text-fg">{token}</code>
            <CopyButton text={token} label="Copiar token" />
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Endpoint</div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-xs text-fg">POST {path}</code>
            <CopyButton text={`${origin}${path}`} label="Copiar URL" />
          </div>
          <p className="mt-1 text-xs text-subtle">Envie o token no cabeçalho <code className="font-mono">X-Mascote-Hook-Token</code>. Corpo JSON de até 64 KB.</p>
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Exemplo (substitua TOKEN pelo valor acima)</div>
          <pre className="overflow-x-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-[11px] leading-relaxed text-muted">{curl}</pre>
        </div>
      </div>
    </section>
  );
}
