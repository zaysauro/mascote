"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { Dialog } from "@/components/Dialog";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Textarea } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { api, ApiError, detailedErrorMessage, type Permission, type Role } from "@/lib/api";
import { fmtInt } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const NAME_RE = /^[a-z0-9_-]{2,40}$/;

const GROUP_LABEL: Record<string, string> = {
  assistant: "Assistente",
  agents: "Agentes",
  tasks: "Tarefas",
  automations: "Automações",
  integrations: "Integrações",
  memory: "Memória",
  reports: "Relatórios",
  users: "Usuários",
  roles: "Perfis",
  departments: "Departamentos",
  settings: "Configurações",
  audit: "Auditoria",
  monitoring: "Monitoramento",
  notifications: "Notificações",
};

function prefixOf(key: string): string {
  const i = key.indexOf(".");
  return i > 0 ? key.slice(0, i) : key;
}

/** Groups permission keys by prefix (tasks.*, reports.* …), keeping known labels. */
function groupPermissions(keys: string[], labels: Map<string, string>) {
  const groups = new Map<string, { key: string; label: string }[]>();
  for (const k of [...keys].sort()) {
    const p = prefixOf(k);
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p)!.push({ key: k, label: labels.get(k) ?? k });
  }
  return [...groups.entries()].map(([prefix, items]) => ({ prefix, title: GROUP_LABEL[prefix] ?? prefix, items }));
}

export default function RolesPage() {
  const { can } = useSession();
  const manage = can("roles.manage");
  const roles = useAsync(() => api.roles());
  const perms = useAsync(() => api.permissions());
  const labels = useMemo(() => new Map((perms.data ?? []).map((p) => [p.key, p.label])), [perms.data]);
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Perfis e permissões"
        description="Perfis definem o que cada pessoa pode fazer. O backend aplica estas regras em toda requisição."
        actions={
          manage && (
            <Button variant="primary" onClick={() => setEditing("new")} disabled={!perms.data}>
              <Icon name="plus" className="h-3.5 w-3.5" />
              Novo perfil
            </Button>
          )
        }
      />
      <div className="mb-4 empty:hidden">
        <InlineSuccess message={ok} />
      </div>

      {roles.loading && !roles.data ? (
        <Card><Loading /></Card>
      ) : roles.error ? (
        <Card><ErrorState message={roles.error} onRetry={roles.reload} /></Card>
      ) : !roles.data?.length ? (
        <Card><EmptyState icon="shield" title="Nenhum perfil definido" /></Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {roles.data.map((r) => (
            <Card
              key={r.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{r.name}</span>
                  {r.is_system && (
                    <Badge tone="neutral">
                      <Icon name="lock" className="h-3 w-3" />
                      Sistema
                    </Badge>
                  )}
                </span>
              }
              description={r.description || undefined}
              actions={
                <>
                  {typeof r.users === "number" && (
                    <span className="flex items-center gap-1 text-xs text-subtle" title="Usuários com este perfil">
                      <Icon name="users" className="h-3.5 w-3.5" />
                      {fmtInt(r.users)}
                    </span>
                  )}
                  {manage && !r.is_system && (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(r)} disabled={!perms.data} aria-label={`Editar perfil ${r.name}`}>
                      Editar
                    </Button>
                  )}
                </>
              }
            >
              {r.permissions.length ? (
                <div className="space-y-2">
                  {groupPermissions(r.permissions, labels).map((g) => (
                    <div key={g.prefix}>
                      <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-subtle">{g.title}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {g.items.map((p) => (
                          <span key={p.key} title={p.key} className="rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">
                            {p.label}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-subtle">Sem permissões.</p>
              )}
              {r.is_system && <p className="mt-3 text-xs text-subtle">Perfis do sistema não podem ser alterados.</p>}
            </Card>
          ))}
        </div>
      )}

      {editing && perms.data && (
        <RoleDialog
          key={editing === "new" ? "new" : editing.id}
          role={editing === "new" ? null : editing}
          permissions={perms.data}
          canGrant={can}
          onClose={() => setEditing(null)}
          onSaved={(r, created) => {
            setOk(created ? `Perfil ${r.name} criado.` : `Perfil ${r.name} atualizado.`);
            setEditing(null);
            roles.reload();
          }}
        />
      )}
    </>
  );
}

function RoleDialog({ role, permissions, canGrant, onClose, onSaved }: {
  role: Role | null;
  permissions: Permission[];
  canGrant: (perm: string) => boolean;
  onClose: () => void;
  onSaved: (r: Role, created: boolean) => void;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [selected, setSelected] = useState<string[]>(role?.permissions ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels = useMemo(() => new Map(permissions.map((p) => [p.key, p.label])), [permissions]);
  const groups = useMemo(() => groupPermissions(permissions.map((p) => p.key), labels), [permissions, labels]);
  const original = new Set(role?.permissions ?? []);

  function toggle(key: string) {
    setSelected((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!role && !NAME_RE.test(name)) {
      setError("Nome: 2–40 caracteres, apenas letras minúsculas, números, _ e -.");
      return;
    }
    setSaving(true);
    try {
      const res = role
        ? await api.updateRole(role.id, { description: description.trim(), permissions: selected })
        : await api.createRole({ name, description: description.trim(), permissions: selected });
      onSaved(res && typeof res === "object" && res.name ? res : { ...(role as Role), name, description, permissions: selected }, !role);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409 && !role
          ? err.message && !/^Erro \d+$/.test(err.message)
            ? err.message
            : `Já existe um perfil chamado "${name}".`
          : detailedErrorMessage(err),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      wide
      title={role ? `Editar perfil ${role.name}` : "Novo perfil"}
      description="Você só pode conceder permissões que você mesmo possui."
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form="role-form" variant="primary" loading={saving}>{role ? "Salvar" : "Criar perfil"}</Button>
        </>
      }
    >
      <form id="role-form" onSubmit={save} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome" hint={role ? "O nome não pode ser alterado." : "Ex.: analista_financeiro"}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase())}
              className="font-mono"
              maxLength={40}
              disabled={!!role}
              required
              autoCapitalize="none"
              spellCheck={false}
            />
          </Field>
          <Field label="Descrição">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={1} maxLength={300} />
          </Field>
        </div>
        <fieldset className="space-y-3">
          <legend className="mb-1 text-xs font-medium text-muted">Permissões ({selected.length})</legend>
          {groups.map((g) => {
            const keys = g.items.map((i) => i.key);
            const allOn = keys.every((k) => selected.includes(k));
            return (
              <div key={g.prefix} className="rounded-md border border-line p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-fg">
                    {g.title} <code className="ml-1 font-mono text-[11px] font-normal text-subtle">{g.prefix}.*</code>
                  </span>
                  <button
                    type="button"
                    className="text-[11px] text-accent underline-offset-4 hover:underline"
                    onClick={() =>
                      setSelected((s) =>
                        allOn
                          ? s.filter((k) => !keys.includes(k))
                          : [...new Set([...s, ...keys.filter((k) => canGrant(k) || original.has(k))])],
                      )
                    }
                  >
                    {allOn ? "Desmarcar grupo" : "Marcar grupo"}
                  </button>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {g.items.map((p) => {
                    const blocked = !canGrant(p.key) && !original.has(p.key) && !selected.includes(p.key);
                    return (
                      <label
                        key={p.key}
                        className={`flex items-start gap-2 text-sm ${blocked ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
                        title={blocked ? "Você não possui esta permissão e não pode concedê-la." : p.key}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 accent-[var(--brand)]"
                          checked={selected.includes(p.key)}
                          onChange={() => toggle(p.key)}
                          disabled={blocked}
                        />
                        <span>
                          <span className="text-fg">{p.label}</span>
                          <code className="block font-mono text-[10px] text-subtle">{p.key}</code>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </fieldset>
        <InlineError message={error} />
      </form>
    </Dialog>
  );
}
