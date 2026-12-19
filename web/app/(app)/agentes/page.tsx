"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { Dialog } from "@/components/Dialog";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { Field, Input, Select, Textarea } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { Table } from "@/components/Table";
import { Toggle } from "@/components/Toggle";
import { api, detailedErrorMessage, type Agent, type AgentKind, type AgentMeta, type AgentUpdate, type Department } from "@/lib/api";
import { LEVEL_LABEL, levelTone } from "@/lib/format";
import { useAsync, useDepartmentNames } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const KIND_LABEL: Record<string, string> = { executive: "Executivo", manager: "Gerente", specialist: "Especialista" };
const AUTONOMY_LABEL: Record<number, string> = {
  1: "1 · Somente consulta",
  2: "2 · Ações internas",
  3: "3 · Executa com aprovação",
  4: "4 · Ações críticas",
};
const AUTONOMY_HELP: Record<number, string> = {
  1: "Consulta dados e responde. Não executa ações.",
  2: "Também executa ações internas de baixo impacto (ex.: criar tarefas, rascunhos).",
};
const MAX_INSTRUCTIONS = 4000;
const CONNECTOR_ALL = "connector:*";

function toolLabel(name: string, description?: string | null) {
  if (name === CONNECTOR_ALL) return "Todas as integrações autorizadas";
  return description || name;
}

export default function AgentsPage() {
  const { can } = useSession();
  const manage = can("agents.manage");
  const { data, error, loading, reload } = useAsync(() => api.agents());
  const meta = useAsync(() => api.agentsMeta(), [], manage);
  const deps = useDepartmentNames();
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Agentes"
        description="Funcionários digitais configurados para esta empresa."
        actions={
          manage && (
            <Button variant="primary" onClick={() => setEditing("new")} disabled={!meta.data}>
              <Icon name="plus" className="h-3.5 w-3.5" />
              Novo agente
            </Button>
          )
        }
      />
      <div className="mb-4 space-y-2 empty:hidden">
        <InlineSuccess message={ok} />
        {manage && meta.error && <InlineError message={`Não foi possível carregar as opções de agentes: ${meta.error}`} />}
      </div>
      <Card bodyClassName="">
        {loading && !data ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (
          <Table
            rows={data ?? []}
            rowKey={(a) => a.id}
            empty={<EmptyState icon="bot" title="Nenhum agente configurado" />}
            columns={[
              {
                key: "name",
                header: "Agente",
                render: (a) => (
                  <div>
                    <div className="font-medium">{a.name}</div>
                    <div className="text-xs text-subtle">{KIND_LABEL[a.kind] ?? a.kind}</div>
                  </div>
                ),
              },
              {
                key: "dep",
                header: "Departamento",
                render: (a) => (
                  <span className="text-muted">{a.department_id ? (a.department_name ?? deps.name(a.department_id)) : "Toda a empresa"}</span>
                ),
              },
              { key: "aut", header: "Autonomia", render: (a) => <span className="whitespace-nowrap text-muted">{AUTONOMY_LABEL[a.autonomy_level] ?? a.autonomy_level}</span> },
              {
                key: "tools",
                header: "Ferramentas",
                render: (a) => (
                  <span className="text-muted" title={a.tools.join(", ") || undefined}>
                    {a.tools.length === 0 ? "—" : a.tools.length === 1 ? "1 ferramenta" : `${a.tools.length} ferramentas`}
                    {a.tools.includes(CONNECTOR_ALL) && <span className="block text-[11px] text-subtle">inclui todas as integrações</span>}
                  </span>
                ),
              },
              {
                key: "model",
                header: "Modelo",
                render: (a) => <span className="text-xs text-muted">{[a.provider, a.model].filter(Boolean).join(" · ") || "Padrão"}</span>,
              },
              { key: "st", header: "Status", render: (a) => <Badge tone={a.is_active ? "success" : "neutral"} dot>{a.is_active ? "Ativo" : "Inativo"}</Badge> },
              ...(manage
                ? [
                    {
                      key: "x",
                      header: <span className="sr-only">Ações</span>,
                      className: "text-right",
                      render: (a: Agent) => (
                        <Button size="sm" variant="ghost" onClick={() => setEditing(a)} disabled={!meta.data} aria-label={`Editar ${a.name}`}>
                          Editar
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Card>

      {editing && meta.data && (
        <AgentDialog
          key={editing === "new" ? "new" : editing.id}
          agent={editing === "new" ? null : editing}
          meta={meta.data}
          departments={deps.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={(a, created) => {
            setOk(created ? `Agente ${a.name} criado.` : `Agente ${a.name} atualizado.`);
            setEditing(null);
            reload();
          }}
        />
      )}
    </>
  );
}

function AgentDialog({ agent, meta, departments, onClose, onSaved }: {
  agent: Agent | null;
  meta: AgentMeta;
  departments: Department[];
  onClose: () => void;
  onSaved: (a: Agent, created: boolean) => void;
}) {
  const kinds = meta.kinds?.length
    ? meta.kinds
    : (["executive", "manager", "specialist"] as const).map((v) => ({ value: v, label: KIND_LABEL[v] }));
  const maxAutonomy = Math.min(Math.max(meta.max_autonomy ?? 2, 1), 2);
  const metaTools = meta.tools ?? [];
  const extraTools = (agent?.tools ?? []).filter((t) => !metaTools.some((m) => m.name === t));

  const [name, setName] = useState(agent?.name ?? "");
  const [kind, setKind] = useState<AgentKind>(agent?.kind ?? ((kinds[0]?.value as AgentKind) || "specialist"));
  const [dept, setDept] = useState(agent?.department_id ?? "");
  const [autonomy, setAutonomy] = useState<number>(agent?.autonomy_level ?? 1);
  const [tools, setTools] = useState<string[]>(agent?.tools ?? []);
  const [instructions, setInstructions] = useState(agent?.instructions ?? "");
  const [provider, setProvider] = useState(agent?.provider ?? "");
  const [model, setModel] = useState(agent?.model ?? "");
  const [active, setActive] = useState(agent?.is_active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleTool(t: string) {
    setTools((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setError("Informe o nome do agente.");
    if (kind === "manager" && !dept) return setError("Agentes gerentes precisam de um departamento.");
    if (instructions.length > MAX_INSTRUCTIONS) return setError(`As instruções devem ter no máximo ${MAX_INSTRUCTIONS} caracteres.`);
    if (autonomy > maxAutonomy && (!agent || autonomy !== agent.autonomy_level)) return setError("Nível de autonomia não permitido.");
    setSaving(true);
    const base = {
      name: name.trim(),
      kind,
      department_id: dept || null,
      tools,
      instructions,
      provider: provider || null,
      model: model.trim() || null,
    };
    try {
      let res: Agent;
      if (agent) {
        const patch: AgentUpdate = { ...base, is_active: active };
        if (autonomy !== agent.autonomy_level) patch.autonomy_level = autonomy;
        res = await api.updateAgent(agent.id, patch);
      } else {
        res = await api.createAgent({ ...base, autonomy_level: autonomy });
      }
      onSaved(res && typeof res === "object" && res.name ? res : ({ ...(agent ?? {}), ...base } as Agent), !agent);
    } catch (err) {
      setError(detailedErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const levels = Array.from({ length: maxAutonomy }, (_, i) => i + 1);

  return (
    <Dialog
      open
      wide
      title={agent ? `Editar ${agent.name}` : "Novo agente"}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form="agent-form" variant="primary" loading={saving}>{agent ? "Salvar" : "Criar agente"}</Button>
        </>
      }
    >
      <form id="agent-form" onSubmit={save} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome">
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
          </Field>
          <Field label="Tipo">
            <Select value={kind} onChange={(e) => setKind(e.target.value as AgentKind)}>
              {kinds.map((k) => (
                <option key={k.value} value={k.value}>{k.label || KIND_LABEL[k.value] || k.value}</option>
              ))}
            </Select>
          </Field>
          <Field label={kind === "manager" ? "Departamento (obrigatório)" : "Departamento"} className="sm:col-span-2">
            <Select value={dept} onChange={(e) => setDept(e.target.value)} required={kind === "manager"}>
              <option value="">{kind === "manager" ? "Selecione…" : "Toda a empresa"}</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
          </Field>
        </div>

        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted">Autonomia</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {levels.map((l) => (
              <label
                key={l}
                className={`flex cursor-pointer gap-3 rounded-md border p-3 transition-colors ${autonomy === l ? "border-brand bg-surface-3" : "border-line hover:border-line-strong"}`}
              >
                <input type="radio" name="autonomy" checked={autonomy === l} onChange={() => setAutonomy(l)} className="mt-0.5 accent-[var(--brand)]" />
                <span>
                  <span className="block text-sm font-medium text-fg">{AUTONOMY_LABEL[l]}</span>
                  <span className="mt-0.5 block text-xs text-muted">{AUTONOMY_HELP[l]}</span>
                </span>
              </label>
            ))}
          </div>
          {agent && agent.autonomy_level > maxAutonomy && autonomy === agent.autonomy_level && (
            <p className="mt-2 text-xs text-amber-400">
              Este agente está no nível {agent.autonomy_level}, que não é mais configurável. Escolha 1 ou 2 para alterá-lo.
            </p>
          )}
          <p className="mt-2 flex items-start gap-1.5 text-xs text-subtle">
            <Icon name="shield" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Ações de impacto (nível 3) e críticas (nível 4) nunca são configuráveis: sempre exigem aprovação humana, qualquer que seja a autonomia do agente.
          </p>
        </fieldset>

        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted">Ferramentas ({tools.length})</legend>
          {metaTools.length === 0 && extraTools.length === 0 ? (
            <p className="text-sm text-subtle">Nenhuma ferramenta disponível.</p>
          ) : (
            <div className="grid max-h-64 gap-1.5 overflow-y-auto rounded-md border border-line p-3 sm:grid-cols-2">
              {metaTools.map((t) => (
                <label key={t.name} className="flex cursor-pointer items-start gap-2 text-sm" title={t.name}>
                  <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={tools.includes(t.name)} onChange={() => toggleTool(t.name)} />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5 text-fg">
                      {toolLabel(t.name, t.name === CONNECTOR_ALL ? null : t.description)}
                      {typeof t.level === "number" && <Badge tone={levelTone(t.level)}>{LEVEL_LABEL[t.level] ?? `Nível ${t.level}`}</Badge>}
                    </span>
                    <code className="block truncate font-mono text-[10px] text-subtle">{t.name}</code>
                  </span>
                </label>
              ))}
              {extraTools.map((t) => (
                <label key={t} className="flex cursor-pointer items-start gap-2 text-sm" title={t}>
                  <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={tools.includes(t)} onChange={() => toggleTool(t)} />
                  <code className="font-mono text-xs text-muted">{t}</code>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <Field
          label="Instruções"
          hint={
            <span className={instructions.length > MAX_INSTRUCTIONS ? "text-red-400" : undefined}>
              {instructions.length}/{MAX_INSTRUCTIONS} caracteres · Contexto, tom e responsabilidades do agente.
            </span>
          }
        >
          <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={6} maxLength={MAX_INSTRUCTIONS} />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Provedor (opcional)">
            <Select value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="">Padrão da instalação</option>
              {(meta.providers ?? []).map((p) => (
                <option key={p.name} value={p.name}>{p.label || p.name}</option>
              ))}
              {provider && !(meta.providers ?? []).some((p) => p.name === provider) && <option value={provider}>{provider}</option>}
            </Select>
          </Field>
          <Field label="Modelo (opcional)" hint="Vazio usa o modelo padrão do provedor.">
            <Input value={model} onChange={(e) => setModel(e.target.value)} maxLength={120} className="font-mono" />
          </Field>
        </div>

        {agent && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-line bg-surface-2 p-3">
            <div>
              <div className="text-sm text-fg">Agente ativo</div>
              <p className="text-xs text-subtle">Agentes inativos não atendem conversas nem executam tarefas.</p>
            </div>
            <Toggle checked={active} onChange={setActive} label="Agente ativo" />
          </div>
        )}

        <InlineError message={error} />
      </form>
    </Dialog>
  );
}
