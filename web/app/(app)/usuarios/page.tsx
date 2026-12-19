"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, errorMessage } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import { useAsync, useDepartmentNames } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const EMPTY = { name: "", email: "", password: "", department_id: "", roles: [] as string[] };

export default function UsersPage() {
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const users = useAsync(() => api.users());
  const deps = useDepartmentNames();
  const manage = can("users.manage");
  const roles = useAsync(() => api.roles(), [], manage);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formOk, setFormOk] = useState<string | null>(null);

  function toggleRole(name: string) {
    setForm((f) => ({ ...f, roles: f.roles.includes(name) ? f.roles.filter((r) => r !== name) : [...f.roles, name] }));
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    setFormOk(null);
    try {
      await api.createUser({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        roles: form.roles,
        department_id: form.department_id || undefined,
      });
      setFormOk(`Usuário ${form.name.trim()} criado.`);
      setForm(EMPTY);
      users.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Usuários"
        description="Pessoas com acesso a esta empresa."
        actions={
          manage && (
            <Button variant={showForm ? "secondary" : "primary"} onClick={() => setShowForm((v) => !v)}>
              <Icon name={showForm ? "x" : "plus"} className="h-3.5 w-3.5" />
              {showForm ? "Fechar" : "Novo usuário"}
            </Button>
          )
        }
      />

      {showForm && manage && (
        <Card title="Novo usuário" className="mb-4">
          <form onSubmit={create} className="grid gap-4 sm:grid-cols-2">
            <Field label="Nome">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </Field>
            <Field label="E-mail">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoComplete="off" />
            </Field>
            <Field label="Senha inicial" hint="Mínimo de 8 caracteres.">
              <Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={8} autoComplete="new-password" />
            </Field>
            <Field label="Departamento">
              <Select value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })}>
                <option value="">Nenhum</option>
                {deps.data?.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <span className="mb-1.5 block text-xs font-medium text-muted">Papéis</span>
              {roles.loading ? (
                <span className="text-xs text-subtle">Carregando papéis…</span>
              ) : roles.error ? (
                <InlineError message={roles.error} />
              ) : (
                <div className="flex flex-wrap gap-2">
                  {roles.data?.map((r) => (
                    <label
                      key={r.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors ${
                        form.roles.includes(r.name) ? "border-brand bg-surface-3 text-fg" : "border-line text-muted hover:border-line-strong"
                      }`}
                      title={r.description ?? undefined}
                    >
                      <input type="checkbox" className="accent-[var(--brand)]" checked={form.roles.includes(r.name)} onChange={() => toggleRole(r.name)} />
                      {r.name}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-2 sm:col-span-2">
              <InlineError message={formError} />
              <InlineSuccess message={formOk} />
              <Button type="submit" variant="primary" loading={saving}>Criar usuário</Button>
            </div>
          </form>
        </Card>
      )}

      <Card bodyClassName="">
        {users.loading && !users.data ? (
          <Loading />
        ) : users.error ? (
          <ErrorState message={users.error} onRetry={users.reload} />
        ) : (
          <Table
            rows={users.data ?? []}
            rowKey={(u) => u.id}
            empty={<EmptyState icon="users" title="Nenhum usuário" />}
            columns={[
              {
                key: "n",
                header: "Nome",
                render: (u) => (
                  <div>
                    <div className="font-medium">{u.name}</div>
                    <div className="text-xs text-subtle">{u.email}</div>
                  </div>
                ),
              },
              { key: "d", header: "Departamento", render: (u) => <span className="text-muted">{deps.name(u.department_id)}</span> },
              {
                key: "r",
                header: "Papéis",
                render: (u) => (
                  <div className="flex flex-wrap gap-1">
                    {u.roles.length ? u.roles.map((r) => <Badge key={r} tone="brand">{r}</Badge>) : <span className="text-subtle">—</span>}
                  </div>
                ),
              },
              { key: "s", header: "Status", render: (u) => <Badge tone={u.is_active ? "success" : "neutral"} dot>{u.is_active ? "Ativo" : "Inativo"}</Badge> },
              { key: "c", header: "Criado em", render: (u) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(u.created_at, tz)}</span> },
            ]}
          />
        )}
      </Card>
    </>
  );
}
