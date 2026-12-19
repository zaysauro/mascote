"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select, Textarea } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { api, errorMessage, type MemorySearchHit, type Visibility } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import { useAsync, useDepartmentNames } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const VIS_LABEL: Record<Visibility, string> = { tenant: "Empresa", department: "Departamento", restricted: "Restrito" };

export default function MemoryPage() {
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const docs = useAsync(() => api.documents());
  const deps = useDepartmentNames();

  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<MemorySearchHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ title: "", content: "", department_id: "", visibility: "tenant" as Visibility, source: "" });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formOk, setFormOk] = useState<string | null>(null);

  async function search(e: FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (!term) {
      setHits(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      setHits(await api.searchMemory(term));
    } catch (err) {
      setSearchError(errorMessage(err));
      setHits(null);
    } finally {
      setSearching(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    setFormOk(null);
    try {
      const doc = await api.createDocument({
        title: form.title.trim(),
        content: form.content,
        visibility: form.visibility,
        department_id: form.department_id || undefined,
        source: form.source.trim() || undefined,
      });
      setFormOk(`Documento "${doc?.title ?? form.title}" adicionado à memória.`);
      setForm({ title: "", content: "", department_id: "", visibility: "tenant", source: "" });
      docs.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Memória organizacional"
        description="Documentos que os agentes consultam, com versão, fonte e controle de visibilidade."
        actions={
          can("memory.write") && (
            <Button variant={showForm ? "secondary" : "primary"} onClick={() => setShowForm((v) => !v)}>
              <Icon name={showForm ? "x" : "plus"} className="h-3.5 w-3.5" />
              {showForm ? "Fechar" : "Novo documento"}
            </Button>
          )
        }
      />

      {showForm && can("memory.write") && (
        <Card title="Novo documento" className="mb-4">
          <form onSubmit={create} className="grid gap-4 sm:grid-cols-2">
            <Field label="Título" className="sm:col-span-2">
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={300} />
            </Field>
            <Field label="Conteúdo" className="sm:col-span-2">
              <Textarea rows={8} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} required />
            </Field>
            <Field label="Visibilidade">
              <Select value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as Visibility })}>
                {(Object.keys(VIS_LABEL) as Visibility[]).map((v) => (
                  <option key={v} value={v}>{VIS_LABEL[v]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Departamento">
              <Select value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })}>
                <option value="">Nenhum</option>
                {deps.data?.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Fonte (opcional)" className="sm:col-span-2" hint="Ex.: nome do sistema, URL ou responsável pela informação.">
              <Input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
            </Field>
            <div className="space-y-2 sm:col-span-2">
              <InlineError message={formError} />
              <InlineSuccess message={formOk} />
              <Button type="submit" variant="primary" loading={saving}>Salvar documento</Button>
            </div>
          </form>
        </Card>
      )}

      <Card title="Buscar na memória" className="mb-4">
        <form onSubmit={search} className="flex gap-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex.: política de reembolso" aria-label="Termo de busca" />
          <Button type="submit" loading={searching}>
            <Icon name="search" className="h-3.5 w-3.5" />
            Buscar
          </Button>
        </form>
        {searchError && <div className="mt-3"><InlineError message={searchError} /></div>}
        {hits && (
          <div className="mt-4">
            {hits.length === 0 ? (
              <p className="text-sm text-muted">Nenhum resultado para “{q}”.</p>
            ) : (
              <ul className="divide-y divide-line rounded-md border border-line">
                {hits.map((h) => (
                  <li key={`${h.document_id}-${h.version}`} className="px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{h.title}</span>
                      <Badge>v{h.version}</Badge>
                      <span className="ml-auto text-xs tabular-nums text-subtle">score {h.score.toFixed(3)}</span>
                    </div>
                    <p className="mt-1 text-sm text-muted">{h.snippet}</p>
                    {h.source && <p className="mt-1 text-xs text-subtle">Fonte: {h.source}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      <Card title="Documentos" bodyClassName="">
        {docs.loading && !docs.data ? (
          <Loading />
        ) : docs.error ? (
          <ErrorState message={docs.error} onRetry={docs.reload} />
        ) : (
          <Table
            rows={docs.data ?? []}
            rowKey={(d) => d.id}
            empty={<EmptyState icon="book" title="Nenhum documento na memória" description="Adicione documentos para que os agentes possam consultá-los." />}
            columns={[
              { key: "t", header: "Título", render: (d) => <span className="font-medium">{d.title}</span> },
              { key: "v", header: "Visibilidade", render: (d) => <Badge tone={d.visibility === "restricted" ? "warning" : "neutral"}>{VIS_LABEL[d.visibility] ?? d.visibility}</Badge> },
              { key: "d", header: "Departamento", render: (d) => <span className="text-muted">{deps.name(d.department_id)}</span> },
              { key: "s", header: "Fonte", render: (d) => <span className="text-muted">{d.source || "—"}</span> },
              { key: "ver", header: "Versão", render: (d) => <span className="tabular-nums text-muted">v{d.version}</span> },
              { key: "u", header: "Atualizado", render: (d) => <span className="whitespace-nowrap text-xs text-muted">{fmtDateTime(d.updated_at, tz)}</span> },
            ]}
          />
        )}
      </Card>
    </>
  );
}
