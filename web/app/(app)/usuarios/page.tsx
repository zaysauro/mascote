"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { InviteLinkBox } from "@/components/Copy";
import { Dialog } from "@/components/Dialog";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { RolePicker } from "@/components/RolePicker";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { Toggle } from "@/components/Toggle";
import { api, detailedErrorMessage, type Role, type User, type UserStatus } from "@/lib/api";
import { fmtDateTime, type Tone } from "@/lib/format";
import { useAsync, useDepartmentNames } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const EMPTY = { name: "", email: "", job_title: "", department_id: "", roles: [] as string[] };

const STATUS: Record<UserStatus, { label: string; tone: Tone }> = {
  active: { label: "Ativo", tone: "success" },
  invited: { label: "Convidado", tone: "warning" },
  inactive: { label: "Inativo", tone: "neutral" },
};

function userStatus(u: User): UserStatus {
  if (u.status && u.status in STATUS) return u.status;
  return u.is_active ? "active" : "inactive";
}

interface InviteShown {
  who: string;
  url: string;
  expires: string | null;
}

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
  const [invite, setInvite] = useState<InviteShown | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageOk, setPageOk] = useState<string | null>(null);
  const [editing, setEditing] = useState<User | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    setPageOk(null);
    const name = form.name.trim();
    try {
      const res = await api.createUser({
        name,
        email: form.email.trim(),
        roles: form.roles,
        department_id: form.department_id || undefined,
        job_title: form.job_title.trim() || undefined,
        invite: true,
      });
      if (res?.invite_url) {
        setInvite({ who: name, url: res.invite_url, expires: res.invite_expires_at ?? null });
      } else {
        setPageOk(`Usuário ${name} criado, mas o servidor não retornou link de convite. Use “Gerar novo convite”.`);
      }
      setForm(EMPTY);
      setShowForm(false);
      users.reload();
    } catch (err) {
      setFormError(detailedErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function reinvite(u: User) {
    setRowBusy(u.id);
    setPageError(null);
    setPageOk(null);
    try {
      const r = await api.userInvite(u.id);
      setInvite({ who: u.name, url: r.invite_url, expires: r.expires_at ?? null });
    } catch (err) {
      setPageError(detailedErrorMessage(err));
    } finally {
      setRowBusy(null);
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
              {showForm ? "Fechar" : "Convidar usuário"}
            </Button>
          )
        }
      />

      {invite && <InviteLinkBox who={invite.who} path={invite.url} expiresAt={invite.expires} timeZone={tz} onClose={() => setInvite(null)} />}
      <div className="mb-4 space-y-2 empty:hidden">
        <InlineError message={pageError} />
        <InlineSuccess message={pageOk} />
      </div>

      {showForm && manage && (
        <Card title="Convidar usuário" description="A pessoa define a própria senha pelo link de convite (válido por 72 horas, uso único)." className="mb-4">
          <form onSubmit={create} className="grid gap-4 sm:grid-cols-2">
            <Field label="Nome">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} />
            </Field>
            <Field label="E-mail">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoComplete="off" />
            </Field>
            <Field label="Cargo (opcional)">
              <Input value={form.job_title} onChange={(e) => setForm({ ...form, job_title: e.target.value })} maxLength={120} />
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
              <span className="mb-1.5 block text-xs font-medium text-muted">Perfis</span>
              {roles.loading ? (
                <span className="text-xs text-subtle">Carregando perfis…</span>
              ) : roles.error ? (
                <InlineError message={roles.error} />
              ) : (
                <RolePicker roles={roles.data ?? []} value={form.roles} onChange={(r) => setForm({ ...form, roles: r })} />
              )}
            </div>
            <div className="space-y-2 sm:col-span-2">
              <InlineError message={formError} />
              <Button type="submit" variant="primary" loading={saving}>Gerar convite</Button>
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
                    {u.job_title && <div className="text-xs text-muted">{u.job_title}</div>}
                  </div>
                ),
              },
              { key: "d", header: "Departamento", render: (u) => <span className="text-muted">{deps.name(u.department_id)}</span> },
              {
                key: "r",
                header: "Perfis",
                render: (u) => (
                  <div className="flex flex-wrap gap-1">
                    {u.roles.length ? u.roles.map((r) => <Badge key={r} tone="brand">{r}</Badge>) : <span className="text-subtle">—</span>}
                  </div>
                ),
              },
              {
                key: "s",
                header: "Status",
                render: (u) => {
                  const st = STATUS[userStatus(u)];
                  return <Badge tone={st.tone} dot>{st.label}</Badge>;
                },
              },
              { key: "c", header: "Criado em", render: (u) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(u.created_at, tz)}</span> },
              ...(manage
                ? [
                    {
                      key: "x",
                      header: <span className="sr-only">Ações</span>,
                      className: "text-right",
                      render: (u: User) => (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {userStatus(u) === "invited" && (
                            <Button size="sm" onClick={() => reinvite(u)} loading={rowBusy === u.id}>
                              Gerar novo convite
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => setEditing(u)} aria-label={`Editar ${u.name}`}>
                            Editar
                          </Button>
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Card>

      {editing && (
        <EditUserDialog
          key={editing.id}
          user={editing}
          roles={roles.data ?? []}
          departments={deps.data ?? []}
          isSelf={editing.id === session.user.id}
          onClose={() => setEditing(null)}
          onSaved={(u) => {
            users.setData((prev) => prev?.map((x) => (x.id === u.id ? { ...x, ...u } : x)));
            setPageOk(`Alterações de ${u.name} salvas.`);
            setEditing(null);
            users.reload();
          }}
        />
      )}
    </>
  );
}

function EditUserDialog({ user, roles, departments, isSelf, onClose, onSaved }: {
  user: User;
  roles: Role[];
  departments: { id: string; name: string }[];
  isSelf: boolean;
  onClose: () => void;
  onSaved: (u: User) => void;
}) {
  const [name, setName] = useState(user.name);
  const [jobTitle, setJobTitle] = useState(user.job_title ?? "");
  const [dept, setDept] = useState(user.department_id ?? "");
  const [userRoles, setUserRoles] = useState<string[]>(user.roles);
  const [active, setActive] = useState(user.is_active);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invited = userStatus(user) === "invited";

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const sameRoles = userRoles.length === user.roles.length && userRoles.every((r) => user.roles.includes(r));
    const payload = {
      ...(name.trim() !== user.name ? { name: name.trim() } : {}),
      ...(jobTitle.trim() !== (user.job_title ?? "") ? { job_title: jobTitle.trim() || null } : {}),
      ...(dept !== (user.department_id ?? "") ? { department_id: dept || null } : {}),
      ...(!sameRoles ? { roles: userRoles } : {}),
      ...(active !== user.is_active ? { is_active: active } : {}),
    };
    if (Object.keys(payload).length === 0) {
      onClose();
      return;
    }
    try {
      const res = await api.updateUser(user.id, payload);
      onSaved(res && typeof res === "object" && res.id ? res : { ...user, ...payload, department_id: payload.department_id ?? user.department_id } as User);
    } catch (err) {
      setError(detailedErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      wide
      title={`Editar ${user.name}`}
      description={user.email}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form="edit-user-form" variant="primary" loading={saving}>Salvar</Button>
        </>
      }
    >
      <form id="edit-user-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome">
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
        </Field>
        <Field label="Cargo">
          <Input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Departamento" className="sm:col-span-2">
          <Select value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">Nenhum</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <span className="mb-1.5 block text-xs font-medium text-muted">Perfis</span>
          <RolePicker roles={roles} value={userRoles} onChange={setUserRoles} />
          <p className="mt-1.5 text-xs text-subtle">Você só pode conceder permissões que você mesmo possui.</p>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-md border border-line bg-surface-2 p-3 sm:col-span-2">
          <div>
            <div className="text-sm text-fg">Acesso ativo</div>
            <p className="text-xs text-subtle">
              {invited
                ? "Usuário convidado: ainda não definiu a senha."
                : isSelf
                  ? "Você não pode desativar a própria conta."
                  : "Desativar encerra imediatamente as sessões desta pessoa."}
            </p>
          </div>
          <Toggle checked={active} onChange={setActive} label="Acesso ativo" disabled={isSelf && user.is_active} />
        </div>
        <div className="sm:col-span-2">
          <InlineError message={error} />
        </div>
      </form>
    </Dialog>
  );
}
