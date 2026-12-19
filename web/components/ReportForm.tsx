"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { api, errorMessage, type Indicator, type Report } from "@/lib/api";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { Button } from "./Button";
import { Card } from "./Card";
import { Icon } from "./Icon";
import { Field, Input, Select } from "./Input";
import { InlineError } from "./States";
import { Toggle } from "./Toggle";

const MAX_INDICATORS = 30;

export function ReportForm({ indicators, onCancel, onCreated }: {
  indicators: { data: Indicator[] | undefined; loading: boolean; error: string | null };
  onCancel: () => void;
  onCreated: (r: Report) => void;
}) {
  const { can, canAny } = useSession();
  const agents = useAsync(() => api.agents(), [], canAny(["agents.read", "agents.manage"]));
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [includeAnalysis, setIncludeAnalysis] = useState(true);
  const [agentId, setAgentId] = useState("");
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const list = (indicators.data ?? []).filter((i) => !filter.trim() || i.name.toLowerCase().includes(filter.trim().toLowerCase()));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErr("Informe o nome do relatório.");
    if (selected.length < 1) return setErr("Selecione ao menos um indicador.");
    if (selected.length > MAX_INDICATORS) return setErr(`Selecione no máximo ${MAX_INDICATORS} indicadores.`);
    setSaving(true);
    setErr(null);
    try {
      const created = await api.createReport({
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        indicator_ids: selected,
        include_analysis: includeAnalysis,
        ...(includeAnalysis && agentId ? { agent_id: agentId } : {}),
      });
      onCreated(created);
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  return (
    <Card className="mb-4" title="Novo relatório" description="Um relatório reúne indicadores e, opcionalmente, uma análise gerada por IA sobre esses dados.">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Ex.: Resumo comercial semanal" autoFocus />
          </Field>
          <Field label="Descrição (opcional)">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
          </Field>
        </div>

        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted">
              Indicadores ({selected.length}/{MAX_INDICATORS})
            </span>
            {(indicators.data?.length ?? 0) > 8 && (
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtrar…" aria-label="Filtrar indicadores" className="h-7 max-w-48 text-xs" />
            )}
          </div>
          {indicators.loading ? (
            <p className="text-sm text-subtle">Carregando indicadores…</p>
          ) : indicators.error ? (
            <InlineError message={`Não foi possível carregar os indicadores: ${indicators.error}`} />
          ) : (indicators.data ?? []).length === 0 ? (
            <p className="text-sm text-subtle">Nenhum indicador disponível. Crie um na aba “Indicadores” primeiro.</p>
          ) : (
            <div className="max-h-56 overflow-y-auto rounded-md border border-line bg-surface-2 p-2" role="group" aria-label="Indicadores do relatório">
              {list.map((i) => (
                <label key={i.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-surface-3">
                  <input
                    type="checkbox"
                    checked={selected.includes(i.id)}
                    disabled={!selected.includes(i.id) && selected.length >= MAX_INDICATORS}
                    onChange={(e) => setSelected((ids) => (e.target.checked ? [...ids, i.id] : ids.filter((x) => x !== i.id)))}
                    className="accent-[var(--brand)]"
                  />
                  <span className="text-fg">{i.name}</span>
                  {i.integration_name && <span className="truncate text-xs text-subtle">{i.integration_name}</span>}
                </label>
              ))}
              {list.length === 0 && <p className="px-1 text-sm text-subtle">Nenhum indicador corresponde ao filtro.</p>}
            </div>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex items-start gap-3 rounded-md border border-line bg-surface-2 p-3">
            <Toggle checked={includeAnalysis} onChange={setIncludeAnalysis} label="Incluir análise gerada por IA" />
            <div>
              <div className="text-sm text-fg">Incluir análise gerada por IA</div>
              <p className="text-xs text-subtle">A análise apenas interpreta os números coletados; ela não cria dados novos.</p>
            </div>
          </div>
          {includeAnalysis && (agents.data || agents.loading || agents.error) && (
            <Field label="Agente da análise (opcional)" hint={agents.error ? `Não foi possível carregar os agentes: ${agents.error}` : undefined}>
              <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={agents.loading || !!agents.error}>
                <option value="">{agents.loading ? "Carregando agentes…" : "Padrão"}</option>
                {(agents.data ?? [])
                  .filter((a) => a.is_active)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </Select>
            </Field>
          )}
        </div>

        <p className="flex items-start gap-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-xs text-muted">
          <Icon name="clock" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Para gerar e enviar este relatório periodicamente, crie uma automação com a ação “Gerar relatório”
            {can("automations.manage") || can("automations.read") ? (
              <>
                {" "}em{" "}
                <Link href="/automacoes" className="text-accent underline-offset-4 hover:underline">
                  Automações
                </Link>
              </>
            ) : null}
            .
          </span>
        </p>

        <InlineError message={err} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Criar relatório
          </Button>
        </div>
      </form>
    </Card>
  );
}
