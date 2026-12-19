"use client";

import { useState, type FormEvent } from "react";
import {
  api,
  errorMessage,
  type Automation,
  type AutomationAction,
  type AutomationCondition,
  type AutomationMeta,
  type AutomationTrigger,
  type ConditionOp,
  type NotifyChannel,
  type NotifyPriority,
  type NotifyRecipients,
} from "@/lib/api";
import {
  CHANNEL_LABEL,
  metaOption,
  OP_LABEL,
  parseConditionValue,
  PRIORITY_LABEL,
  ROLE_LABEL,
  TEMPLATE_VARS,
  describeCron,
} from "@/lib/automations";
import { type AsyncState, useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { Button } from "./Button";
import { Card } from "./Card";
import { Icon } from "./Icon";
import { Field, Input, Select, Textarea } from "./Input";
import { InlineError } from "./States";

// Contract enumerations (docs/API_CONTRACT.md, Phase 4) used only if /meta omits them.
const DEFAULT_CHANNELS = ["dashboard", "whatsapp", "email"];
const DEFAULT_OPS = ["==", "!=", ">", ">=", "<", "<=", "contains"];
const DEFAULT_ROLES = ["owner", "manager", "employee"];
const PRIORITIES: NotifyPriority[] = ["low", "normal", "high", "critical"];
const CUSTOM = "__custom__";

interface ConditionDraft {
  key: number;
  source: "payload" | "capability";
  path: string;
  op: ConditionOp;
  value: string;
  integration_id: string;
  capability: string;
}

let condSeq = 0;
const newCondition = (): ConditionDraft => ({ key: ++condSeq, source: "payload", path: "", op: "==", value: "", integration_id: "", capability: "" });

function CapabilitySelect({ integrationId, value, onChange }: { integrationId: string; value: string; onChange: (v: string) => void }) {
  const detail = useAsync(() => api.integration(integrationId), [integrationId], !!integrationId);
  const caps = (detail.data?.capabilities ?? []).filter((c) => c.level === 1 && c.enabled);
  if (!integrationId) return <Input value={value} disabled placeholder="Escolha a integração" />;
  if (detail.error || (detail.data && caps.length === 0)) {
    return <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="nome_da_capacidade" aria-label="Capacidade" />;
  }
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={detail.loading} aria-label="Capacidade">
      <option value="">{detail.loading ? "Carregando…" : "Selecione"}</option>
      {caps.map((c) => (
        <option key={c.name} value={c.name}>
          {c.name}
        </option>
      ))}
    </Select>
  );
}

export function AutomationForm({ meta, onCancel, onCreated }: {
  meta: AsyncState<AutomationMeta>;
  onCancel: () => void;
  onCreated: (a: Automation) => void;
}) {
  const { session, can, canAny } = useSession();
  const tenantTz = meta.data?.timezone || session.tenant.timezone;
  const agents = useAsync(() => api.agents(), [], can("agents.read") || can("agents.manage"));
  const canIntegrations = can("integrations.read") || can("integrations.manage");
  const integrations = useAsync(() => api.integrations(), [], canIntegrations);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [triggerType, setTriggerType] = useState<AutomationTrigger["type"]>("schedule");
  const [preset, setPreset] = useState<string>("");
  const [customCron, setCustomCron] = useState("");
  const [tzOverride, setTzOverride] = useState("");
  const [eventType, setEventType] = useState("");
  const [conditions, setConditions] = useState<ConditionDraft[]>([]);
  const [actionType, setActionType] = useState<AutomationAction["type"]>("task");
  const [objective, setObjective] = useState("");
  const [agentId, setAgentId] = useState("");
  const [channel, setChannel] = useState<NotifyChannel>("dashboard");
  const [priority, setPriority] = useState<NotifyPriority>("normal");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [recipientMode, setRecipientMode] = useState<"users" | "department" | "role">("users");
  const [userIds, setUserIds] = useState<string[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [role, setRole] = useState("");
  const [minInterval, setMinInterval] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [reportId, setReportId] = useState("");
  const needsRecipients = actionType === "notify" || actionType === "report";
  const users = useAsync(() => api.users(), [], needsRecipients && recipientMode === "users");
  const departments = useAsync(() => api.departments(), [], needsRecipients && recipientMode === "department");
  const canReports = canAny(["reports.read", "reports.manage"]);
  const reports = useAsync(() => api.reports(), [], actionType === "report" && canReports);

  const presets = meta.data?.presets ?? [];
  const eventTypes = meta.data?.event_types?.length
    ? meta.data.event_types
    : ["task.completed", "task.failed", "task.waiting_approval", "integration.down", "notification.failed", "indicator.alert"].map((t) => ({ type: t, label: t }));
  const channels = (meta.data?.channels?.length ? meta.data.channels : DEFAULT_CHANNELS).map((o) => metaOption(o, CHANNEL_LABEL));
  const ops = (meta.data?.ops?.length ? meta.data.ops : DEFAULT_OPS).map((o) => metaOption(o, OP_LABEL));
  const roles = (meta.data?.roles?.length ? meta.data.roles : DEFAULT_ROLES).map((o) => metaOption(o, ROLE_LABEL));

  const effectivePreset = preset || (presets[0]?.cron ?? CUSTOM);
  const cron = effectivePreset === CUSTOM ? customCron.trim() : effectivePreset;
  const cronHuman = cron ? describeCron(cron) : null;

  const updateCond = (key: number, patch: Partial<ConditionDraft>) => setConditions((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  function buildTrigger(): AutomationTrigger | string {
    if (triggerType === "schedule") {
      if (!cron) return "Informe a expressão cron.";
      if (cron.split(/\s+/).length !== 5) return "A expressão cron deve ter 5 campos (minuto hora dia mês dia-da-semana).";
      return { type: "schedule", cron, ...(tzOverride.trim() ? { timezone: tzOverride.trim() } : {}) };
    }
    if (triggerType === "event") {
      const ev = eventType || eventTypes[0]?.type;
      if (!ev) return "Escolha o tipo de evento.";
      return { type: "event", event: ev };
    }
    return { type: "webhook" };
  }

  function buildConditions(): AutomationCondition[] | string {
    const out: AutomationCondition[] = [];
    for (const c of conditions) {
      if (!c.path.trim()) return "Cada condição precisa de um campo (caminho).";
      const value = parseConditionValue(c.value);
      if (c.source === "payload") out.push({ source: "payload", path: c.path.trim(), op: c.op, value });
      else {
        if (!c.integration_id || !c.capability.trim()) return "Condições de capacidade precisam de integração e capacidade.";
        out.push({ source: "capability", integration_id: c.integration_id, capability: c.capability.trim(), path: c.path.trim(), op: c.op, value });
      }
    }
    return out;
  }

  function buildAction(): AutomationAction | string {
    if (actionType === "task") {
      if (!objective.trim()) return "Informe o objetivo da tarefa.";
      return { type: "task", objective: objective.trim(), ...(agentId ? { agent_id: agentId } : {}) };
    }
    if (actionType === "report" && !reportId) return "Escolha o relatório a gerar.";
    if (actionType === "notify" && (!title.trim() || !message.trim())) return "Informe o título e a mensagem da notificação.";
    let recipients: NotifyRecipients;
    if (recipientMode === "users") {
      if (!userIds.length) return "Selecione ao menos um destinatário.";
      recipients = { user_ids: userIds };
    } else if (recipientMode === "department") {
      if (!departmentId) return "Escolha o departamento.";
      recipients = { department_id: departmentId };
    } else {
      if (!role) return "Escolha o perfil.";
      recipients = { role };
    }
    if (actionType === "report") return { type: "report", report_id: reportId, channel, recipients };
    return { type: "notify", channel, priority, title: title.trim(), message: message.trim(), recipients };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErr("Informe o nome da automação.");
    const trigger = buildTrigger();
    if (typeof trigger === "string") return setErr(trigger);
    const conds = buildConditions();
    if (typeof conds === "string") return setErr(conds);
    const action = buildAction();
    if (typeof action === "string") return setErr(action);
    let interval: number | undefined;
    if (minInterval.trim()) {
      interval = Number(minInterval);
      if (!Number.isInteger(interval) || interval < 0) return setErr("O intervalo mínimo deve ser um número inteiro de minutos.");
    }
    setSaving(true);
    setErr(null);
    try {
      const created = await api.createAutomation({
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        trigger,
        ...(conds.length ? { conditions: conds } : {}),
        action,
        ...(interval !== undefined ? { min_interval_minutes: interval } : {}),
        enabled: true,
      });
      onCreated(created);
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  const activeAgents = (agents.data ?? []).filter((a) => a.is_active);
  const sectionTitle = "mb-3 text-xs font-medium uppercase tracking-wider text-subtle";

  return (
    <Card className="mb-4" title="Nova automação" description="Defina quando ela roda, sob quais condições e o que faz. A automação executa com as suas permissões.">
      <form onSubmit={submit} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Ex.: Resumo diário de vendas" autoFocus />
          </Field>
          <Field label="Descrição (opcional)">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
          </Field>
        </div>

        {meta.error && <InlineError message={`Não foi possível carregar as opções de automação: ${meta.error}`} />}

        {/* Trigger */}
        <fieldset className="rounded-md border border-line p-4">
          <legend className="sr-only">Gatilho</legend>
          <div className={sectionTitle}>Gatilho</div>
          <div className="mb-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Tipo de gatilho">
            {(
              [
                ["schedule", "Agendamento"],
                ["event", "Evento"],
                ["webhook", "Webhook"],
              ] as const
            ).map(([v, l]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={triggerType === v}
                onClick={() => setTriggerType(v)}
                className={`rounded-md border px-3 py-1.5 text-sm transition-colors ${
                  triggerType === v ? "border-brand bg-surface-3 text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg"
                }`}
              >
                {l}
              </button>
            ))}
          </div>

          {triggerType === "schedule" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Frequência">
                <Select value={effectivePreset} onChange={(e) => setPreset(e.target.value)} disabled={meta.loading}>
                  {presets.map((p) => (
                    <option key={p.cron} value={p.cron}>
                      {p.label}
                    </option>
                  ))}
                  <option value={CUSTOM}>Personalizado (cron)</option>
                </Select>
              </Field>
              {effectivePreset === CUSTOM ? (
                <Field label="Expressão cron" hint="5 campos: minuto hora dia mês dia-da-semana. Intervalo mínimo de 5 minutos.">
                  <Input value={customCron} onChange={(e) => setCustomCron(e.target.value)} placeholder="0 8 * * 1-5" className="font-mono" spellCheck={false} />
                </Field>
              ) : (
                <Field label="Expressão cron">
                  <Input value={cron} readOnly className="font-mono" aria-readonly="true" />
                </Field>
              )}
              <Field label="Fuso horário (opcional)" hint={`Padrão da empresa: ${tenantTz}`}>
                <Input value={tzOverride} onChange={(e) => setTzOverride(e.target.value)} placeholder={tenantTz} />
              </Field>
              <div className="flex items-end">
                <p className="text-sm text-muted" aria-live="polite">
                  {cron ? (cronHuman ? `${cronHuman} (${tzOverride.trim() || tenantTz})` : `Cron: ${cron}`) : ""}
                </p>
              </div>
            </div>
          )}

          {triggerType === "event" && (
            <Field label="Tipo de evento" hint="Eventos gerados pela própria automação não disparam automações (evita loops).">
              <Select value={eventType || eventTypes[0]?.type || ""} onChange={(e) => setEventType(e.target.value)}>
                {eventTypes.map((ev) => (
                  <option key={ev.type} value={ev.type}>
                    {ev.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {triggerType === "webhook" && (
            <p className="text-sm text-muted">
              Sistemas externos chamarão <code className="font-mono text-xs text-fg">POST /api/hooks/&#123;id&#125;</code> com o cabeçalho{" "}
              <code className="font-mono text-xs text-fg">X-Mascote-Hook-Token</code>. O token é exibido uma única vez, logo após a criação.
            </p>
          )}
        </fieldset>

        {/* Conditions */}
        <fieldset className="rounded-md border border-line p-4">
          <legend className="sr-only">Condições</legend>
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="text-xs font-medium uppercase tracking-wider text-subtle">Condições (opcional)</div>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConditions((cs) => [...cs, newCondition()])}>
              <Icon name="plus" className="h-3.5 w-3.5" />
              Adicionar condição
            </Button>
          </div>
          {conditions.length === 0 ? (
            <p className="text-sm text-subtle">Sem condições: a automação executa sempre que o gatilho disparar. Se houver condições, todas precisam ser verdadeiras.</p>
          ) : (
            <ul className="space-y-3">
              {conditions.map((c, i) => (
                <li key={c.key} className="rounded-md border border-line bg-surface-2 p-3">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Field label="Origem">
                      <Select value={c.source} onChange={(e) => updateCond(c.key, { source: e.target.value as ConditionDraft["source"] })}>
                        <option value="payload">Dados do gatilho (payload)</option>
                        <option value="capability" disabled={!canIntegrations}>
                          Consulta a integração (nível 1)
                        </option>
                      </Select>
                    </Field>
                    {c.source === "capability" && (
                      <>
                        <Field label="Integração">
                          <Select
                            value={c.integration_id}
                            onChange={(e) => updateCond(c.key, { integration_id: e.target.value, capability: "" })}
                            disabled={integrations.loading}
                          >
                            <option value="">{integrations.loading ? "Carregando…" : "Selecione"}</option>
                            {(integrations.data ?? []).map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.name}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="Capacidade">
                          <CapabilitySelect integrationId={c.integration_id} value={c.capability} onChange={(v) => updateCond(c.key, { capability: v })} />
                        </Field>
                      </>
                    )}
                    <Field label="Campo" hint={c.source === "payload" ? "Caminho com pontos, ex.: status" : "Caminho no resultado, ex.: comercial.leads_novos_7d"}>
                      <Input value={c.path} onChange={(e) => updateCond(c.key, { path: e.target.value })} className="font-mono" spellCheck={false} />
                    </Field>
                    <Field label="Operador">
                      <Select value={c.op} onChange={(e) => updateCond(c.key, { op: e.target.value as ConditionOp })}>
                        {ops.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.value} · {o.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Valor" hint="Números e true/false são interpretados automaticamente.">
                      <Input value={c.value} onChange={(e) => updateCond(c.key, { value: e.target.value })} />
                    </Field>
                  </div>
                  <div className="mt-2 flex justify-end">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setConditions((cs) => cs.filter((x) => x.key !== c.key))} aria-label={`Remover condição ${i + 1}`}>
                      Remover
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        {/* Action */}
        <fieldset className="rounded-md border border-line p-4">
          <legend className="sr-only">Ação</legend>
          <div className={sectionTitle}>Ação</div>
          <div className="mb-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Tipo de ação">
            {(
              [
                ["task", "Criar tarefa"],
                ["notify", "Notificar"],
                ["report", "Gerar relatório"],
              ] as const
            ).map(([v, l]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={actionType === v}
                onClick={() => setActionType(v)}
                className={`rounded-md border px-3 py-1.5 text-sm transition-colors ${
                  actionType === v ? "border-brand bg-surface-3 text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg"
                }`}
              >
                {l}
              </button>
            ))}
          </div>

          {actionType === "task" ? (
            <div className="space-y-4">
              <Field label="Objetivo" hint="Os dados do gatilho são anexados como bloco de dados, nunca como instruções. Passos de impacto ainda exigem aprovação.">
                <Textarea value={objective} onChange={(e) => setObjective(e.target.value)} rows={3} placeholder="O que o agente deve alcançar a cada execução?" />
              </Field>
              {(agents.data || agents.loading) && (
                <Field label="Agente (opcional)" hint={agents.error ? `Não foi possível carregar os agentes: ${agents.error}` : undefined}>
                  <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={agents.loading}>
                    <option value="">{agents.loading ? "Carregando agentes…" : "Escolha automática"}</option>
                    {activeAgents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} · nível {a.autonomy_level}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {actionType === "report" && (
                <Field
                  label="Relatório"
                  hint={
                    !canReports
                      ? "Você não tem permissão para ver relatórios."
                      : reports.error
                        ? `Não foi possível carregar os relatórios: ${reports.error}`
                        : reports.data && reports.data.length === 0
                          ? "Nenhum relatório criado ainda. Crie um em Relatórios."
                          : "Gera o relatório e avisa os destinatários com um link para o resultado."
                  }
                >
                  <Select value={reportId} onChange={(e) => setReportId(e.target.value)} disabled={!canReports || reports.loading || !!reports.error}>
                    <option value="">{reports.loading ? "Carregando relatórios…" : "Selecione"}</option>
                    {(reports.data ?? []).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Canal">
                  <Select value={channel} onChange={(e) => setChannel(e.target.value as NotifyChannel)}>
                    {channels.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                {actionType === "notify" && (
                  <Field label="Prioridade" hint="Crítica ignora o horário de silêncio.">
                    <Select value={priority} onChange={(e) => setPriority(e.target.value as NotifyPriority)}>
                      {PRIORITIES.map((p) => (
                        <option key={p} value={p}>
                          {PRIORITY_LABEL[p]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
              {channel !== "dashboard" && (
                <p className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-400" role="note">
                  <Icon name="alert" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Mensagens externas ({CHANNEL_LABEL[channel] ?? channel}) exigem aprovação: a automação fica “Aguardando aprovação” até alguém com permissão
                  aprovar. Enquanto o canal estiver em simulação, nada sai do sistema.
                </p>
              )}
              {actionType === "notify" && (
                <>
                <Field label="Título">
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Ex.: Resumo de {{run.date}}" />
                </Field>
                <Field
                  label="Mensagem"
                  hint={
                    <>
                      Variáveis disponíveis:{" "}
                      {TEMPLATE_VARS.map((v, i) => (
                        <span key={v}>
                          {i > 0 && ", "}
                          <code className="font-mono text-fg/80">{v}</code>
                        </span>
                      ))}
                    </>
                  }
                >
                  <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} />
                </Field>
                </>
              )}

              <div>
                <div className="mb-1.5 text-xs font-medium text-muted">Destinatários</div>
                <div className="mb-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Tipo de destinatário">
                  {(
                    [
                      ["users", "Usuários"],
                      ["department", "Departamento"],
                      ["role", "Perfil"],
                    ] as const
                  ).map(([v, l]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={recipientMode === v}
                      onClick={() => setRecipientMode(v)}
                      className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                        recipientMode === v ? "border-brand bg-surface-3 text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg"
                      }`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
                {recipientMode === "users" &&
                  (users.loading ? (
                    <p className="text-sm text-subtle">Carregando usuários…</p>
                  ) : users.error ? (
                    <InlineError message={`Não foi possível carregar os usuários: ${users.error}`} />
                  ) : (
                    <div className="max-h-48 overflow-y-auto rounded-md border border-line bg-surface-2 p-2" role="group" aria-label="Usuários destinatários">
                      {(users.data ?? []).filter((u) => u.is_active).length === 0 ? (
                        <p className="px-1 text-sm text-subtle">Nenhum usuário ativo.</p>
                      ) : (
                        (users.data ?? [])
                          .filter((u) => u.is_active)
                          .map((u) => (
                            <label key={u.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-surface-3">
                              <input
                                type="checkbox"
                                checked={userIds.includes(u.id)}
                                onChange={(e) => setUserIds((ids) => (e.target.checked ? [...ids, u.id] : ids.filter((x) => x !== u.id)))}
                                className="accent-[var(--brand)]"
                              />
                              <span className="text-fg">{u.name}</span>
                              <span className="truncate text-xs text-subtle">{u.email}</span>
                            </label>
                          ))
                      )}
                    </div>
                  ))}
                {recipientMode === "department" && (
                  <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} disabled={departments.loading} aria-label="Departamento">
                    <option value="">{departments.loading ? "Carregando…" : departments.error ? "Erro ao carregar departamentos" : "Selecione"}</option>
                    {(departments.data ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </Select>
                )}
                {recipientMode === "role" && (
                  <Select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Perfil">
                    <option value="">Selecione</option>
                    {roles.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                )}
                <p className="mt-1.5 text-xs text-subtle">Destinatários fora do seu departamento exigem permissão para ver todas as tarefas.</p>
              </div>
            </div>
          )}
        </fieldset>

        <Field label="Intervalo mínimo entre execuções (minutos, opcional)" hint="Execuções mais próximas que isso são ignoradas. Não se aplica a execuções manuais." className="sm:max-w-sm">
          <Input type="number" min={0} step={1} value={minInterval} onChange={(e) => setMinInterval(e.target.value)} placeholder="0" />
        </Field>

        <InlineError message={err} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Criar automação
          </Button>
        </div>
      </form>
    </Card>
  );
}
