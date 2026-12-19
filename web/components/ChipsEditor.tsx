"use client";

import { useState, type KeyboardEvent } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Input } from "./Input";

/** Edits a list of short strings as removable chips (Enter or comma adds). */
export function ChipsEditor({ label, values, onChange, max = 30, maxLength = 80, placeholder }: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  max?: number;
  maxLength?: number;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);

  function add() {
    const v = draft.trim().replace(/\s+/g, " ");
    if (!v) return;
    if (values.length >= max) {
      setNote(`Limite de ${max} itens.`);
      return;
    }
    if (values.some((x) => x.toLowerCase() === v.toLowerCase())) {
      setNote(`"${v}" já está na lista.`);
      return;
    }
    onChange([...values, v.slice(0, maxLength)]);
    setDraft("");
    setNote(null);
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !draft && values.length) {
      onChange(values.slice(0, -1));
    }
  }

  return (
    <div>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder={placeholder}
          maxLength={maxLength}
          aria-label={label}
          disabled={values.length >= max}
        />
        <Button type="button" onClick={add} disabled={!draft.trim() || values.length >= max}>
          <Icon name="plus" className="h-3.5 w-3.5" />
          Adicionar
        </Button>
      </div>
      {note && <p className="mt-1.5 text-xs text-amber-400" role="status">{note}</p>}
      {values.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={label}>
          {values.map((v) => (
            <li key={v} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 py-0.5 pl-2.5 pr-1 text-sm text-fg">
              {v}
              <button
                type="button"
                onClick={() => onChange(values.filter((x) => x !== v))}
                className="rounded-full p-0.5 text-subtle hover:bg-surface-3 hover:text-fg"
                aria-label={`Remover ${v}`}
              >
                <Icon name="x" className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-xs text-subtle">{values.length}/{max}</p>
    </div>
  );
}
