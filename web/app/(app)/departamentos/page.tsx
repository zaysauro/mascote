"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Field, Input } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, errorMessage } from "@/lib/api";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

export default function DepartmentsPage() {
  const { can } = useSession();
  const deps = useAsync(() => api.departments());
  const users = useAsync(() => api.users(), [], can("users.read"));
  const userName = (id: string | null) => (id ? (users.data?.find((u) => u.id === id)?.name ?? id.slice(0, 8)) : "—");

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await api.createDepartment({ name: name.trim(), description: description.trim() || undefined });
      setName("");
      setDescription("");
      deps.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title="Departamentos" description="Estrutura organizacional usada para escopo de agentes, memória e permissões." />

      {can("departments.manage") && (
        <Card title="Novo departamento" className="mb-4">
          <form onSubmit={create} className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
            <Field label="Nome">
              <Input value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Descrição (opcional)">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <Button type="submit" variant="primary" loading={saving}>Adicionar</Button>
            {formError && <div className="sm:col-span-3"><InlineError message={formError} /></div>}
          </form>
        </Card>
      )}

      <Card bodyClassName="">
        {deps.loading && !deps.data ? (
          <Loading />
        ) : deps.error ? (
          <ErrorState message={deps.error} onRetry={deps.reload} />
        ) : (
          <Table
            rows={deps.data ?? []}
            rowKey={(d) => d.id}
            empty={<EmptyState icon="building" title="Nenhum departamento" />}
            columns={[
              { key: "n", header: "Nome", render: (d) => <span className="font-medium">{d.name}</span> },
              { key: "d", header: "Descrição", render: (d) => <span className="text-muted">{d.description || "—"}</span> },
              { key: "m", header: "Gestor", render: (d) => <span className="text-muted">{userName(d.manager_user_id)}</span> },
            ]}
          />
        )}
      </Card>
    </>
  );
}
