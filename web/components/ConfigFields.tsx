"use client";

import type { ConfigField } from "@/lib/api";
import type { ConfigDraft } from "@/lib/integrationConfig";
import { Field, Input, Textarea } from "./Input";
import { Toggle } from "./Toggle";

/** Renders an integration config form from the type's `config_fields`. */
export function ConfigFields({ fields, draft, onChange, errors = {}, disabled }: {
  fields: ConfigField[];
  draft: ConfigDraft;
  onChange: (next: ConfigDraft) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
}) {
  if (!fields.length) return <p className="text-sm text-subtle">Este tipo de integração não possui campos de configuração.</p>;
  const set = (name: string, v: string | boolean) => onChange({ ...draft, [name]: v });
  return (
    <div className="space-y-4">
      {fields.map((f) => {
        const label = `${f.label}${f.required ? " *" : ""}`;
        const err = errors[f.name];
        const hint = (
          <>
            {f.type === "string_list" && <span className="block">Separe os valores por vírgula.</span>}
            {f.help && <span className="block">{f.help}</span>}
            {err && <span className="block text-red-400">{err}</span>}
          </>
        );
        const hasHint = f.type === "string_list" || !!f.help || !!err;
        const v = draft[f.name];
        if (f.type === "boolean") {
          return (
            <div key={f.name} className="flex items-start justify-between gap-4 rounded-md border border-line bg-surface-2 px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-muted">{label}</div>
                {hasHint && <div className="mt-0.5 text-xs text-subtle">{hint}</div>}
              </div>
              <Toggle checked={v === true} onChange={(n) => set(f.name, n)} disabled={disabled} label={f.label} />
            </div>
          );
        }
        const text = typeof v === "string" ? v : "";
        return (
          <Field key={f.name} label={label} hint={hasHint ? hint : undefined}>
            {f.type === "json" ? (
              <Textarea
                rows={5}
                value={text}
                onChange={(e) => set(f.name, e.target.value)}
                disabled={disabled}
                spellCheck={false}
                className="font-mono text-xs"
                placeholder="{ }"
                aria-invalid={!!err}
              />
            ) : (
              <Input
                type={f.type === "url" ? "url" : f.type === "integer" ? "number" : "text"}
                step={f.type === "integer" ? 1 : undefined}
                value={text}
                onChange={(e) => set(f.name, e.target.value)}
                disabled={disabled}
                placeholder={f.type === "url" ? "https://" : f.type === "string_list" ? "valor1, valor2" : undefined}
                aria-invalid={!!err}
              />
            )}
          </Field>
        );
      })}
    </div>
  );
}
