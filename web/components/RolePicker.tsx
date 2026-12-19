"use client";

import type { Role } from "@/lib/api";
import { Icon } from "./Icon";

/** Multi-select of roles as checkbox chips. */
export function RolePicker({ roles, value, onChange, disabled }: { roles: Role[]; value: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  function toggle(name: string) {
    onChange(value.includes(name) ? value.filter((r) => r !== name) : [...value, name]);
  }
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Perfis">
      {roles.map((r) => (
        <label
          key={r.id}
          className={`flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors ${
            value.includes(r.name) ? "border-brand bg-surface-3 text-fg" : "border-line text-muted hover:border-line-strong"
          } ${disabled ? "pointer-events-none opacity-60" : ""}`}
          title={r.description ?? undefined}
        >
          <input type="checkbox" className="accent-[var(--brand)]" checked={value.includes(r.name)} onChange={() => toggle(r.name)} disabled={disabled} />
          {r.name}
          {r.is_system && <Icon name="lock" className="h-3 w-3 text-subtle" />}
        </label>
      ))}
    </div>
  );
}
