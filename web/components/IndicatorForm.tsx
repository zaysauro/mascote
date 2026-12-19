"use client";

import { useState, type FormEvent } from "react";
import { api, errorMessage, type AlertOp, type Indicator, type IndicatorCreate } from "@/lib/api";
import { describeCron, OP_LABEL } from "@/lib/automations";
import { ALERT_OPS, DIRECTION_LABEL, fmtValue, REFRESH_PRESETS, rowsToParams, UNIT_OPTIONS } from "@/lib/bi";
import { useAsync } from "@/lib/hooks";
import { Button } from "./Button";
import { Card } from "./Card";
import { Icon } from "./Icon";
import { Field, Input, Select } from "./Input";
import { InlineError } from "./States";
import { Toggle } from "./Toggle";

const CUSTOM = "__custom__";

interface ParamRow {
  key: number;
  name: string;
  value: string;
}
let paramSeq = 0;
const newParam = (): ParamRow => ({ key: ++paramSeq, name: "", value: "" });

/** Unit select with a free-text "Outra" option. */
export function UnitField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const known = UNIT_OPTIONS.some((u) => u.value === value);
  const [custom, setCustom] = useState(!known);
  return (
    <Field label="Unidade">
      <div className="flex gap-2">
        <Select
          value={custom ? CUSTOM : value}
          onChange={(e) => {
            if (e.target.value === CUSTOM) {
              setCustom(true);
              onChange("");
            } else {
              setCustom(false);
              onChange(e.target.value);
            }
          }}
        >
          {UNIT_OPTIONS.map((u) => (
            <option key={u.value} value={u.value}>
              {u.label}
            </option>
          ))}
          <option value={CUSTOM}>Outra…</option>
        </Select>
        {custom && <Input value={value} onChange={(e) => onChange(e.target.value)} maxLength={16} placeholder="ex.: kg" aria-label="Unidade personalizada" className="max-w-28" />}
      </div>
    </Field>
  );
}

/** Refresh frequency presets + custom cron. */
export function RefreshField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const isPreset = REFRESH_PRESETS.some((p) => p.cron === value);
  const [custom, setCustom] = useState(!isPreset);
  const human = value.trim() ? describeCron(value.trim()) : null;
  return (
    <Field label="Atualização automática" hint={custom ? `5 campos cron; intervalo mínimo de 15 minutos.${human ? ` ${human}.` : ""}` : undefined}>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Select
          value={custom ? CUSTOM : value}
          onChange={(e) => {
            if (e.target.value === CUSTOM) setCustom(true);
            else {
              setCustom(false);
              onChange(e.target.value);
            }
          }}
        >
          {REFRESH_PRESETS.map((p) => (
            <option key={p.cron} value={p.cron}>
              {p.label}
            </option>
          ))}
          <option value={CUSTOM}>Personalizado (cron)</option>
        </Select>
        {custom && <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="0 */2 * * *" className="font-mono" spellCheck={false} aria-label="Expressão cron" />}
      </div>
    </Field>
  );
}

/** Alert toggle + op + threshold. */
export function AlertField({
  enabled,
  onEnabled,
  op,
  onOp,
  value,
  onValue,
}: {
  enabled: boolean;
  onEnabled: (v: boolean) => void;
  op: AlertOp;
  onOp: (v: AlertOp) => void;
  value: string;
  onValue: (v: string) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs font-medium text-muted">
        <Toggle checked={enabled} onChange={onEnabled} label="Ativar alerta" />
        Alerta (opcional)
      </div>
      {enabled && (
        <div className="flex gap-2">
          <Select value={op} onChange={(e) => onOp(e.target.value as AlertOp)} aria-label="Operador do alerta" className="max-w-48">
            {ALERT_OPS.map((o) => (
              <option key={o} value={o}>
                {o} · {OP_LABEL[o] ?? o}
              </option>
            ))}
          </Select>
          <Input type="number" step="any" value={value} onChange={(e) => onValue(e.target.value)} placeholder="Limite" aria-label="Valor limite do alerta" />
        </div>
      )}
      <p className="text-xs text-subtle">Quando o valor entra em alerta, é gerado o evento “indicador em alerta”, utilizável em automações.</p>
    </div>
  );
}

export function IndicatorForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (i: Indicator) => void }) {
  const integrations = useAsync(() => api.integrations());
  const [integrationId, setIntegrationId] = useState("");
  const detail = useAsync(() => api.integration(integrationId), [integrationId], !!integrationId);
  const caps = (detail.data?.capabilities ?? []).filter((c) => c.level === 1 && c.enabled !== false);

  const [capability, setCapability] = useState("");
  const [params, setParams] = useState<ParamRow[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoverErr, setDiscoverErr] = useState<string | null>(null);
  const [paths, setPaths] = useState<{ path: string; value: number }[] | null>(null);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [unit, setUnit] = useState("");
  const [direction, setDirection] = useState<"up" | "down">("up");
  const [alertOn, setAlertOn] = useState(false);
  const [alertOp, setAlertOp] = useState<AlertOp>(">");
  const [alertValue, setAlertValue] = useState("");
  const [cron, setCron] = useState(REFRESH_PRESETS[0].cron);
  const [maxAge, setMaxAge] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const resetDiscovery = () => {
    setPaths(null);
    setDiscoverErr(null);
  };
  const updateParam = (key: number, patch: Partial<ParamRow>) => {
    setParams((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
    resetDiscovery();
  };

  async function discover() {
    if (!integrationId || !capability) return setDiscoverErr("Escolha a integração e a capacidade.");
    setDiscovering(true);
    setDiscoverErr(null);
    try {
      const r = await api.discoverIndicator(integrationId, capability, rowsToParams(params.map((p) => ({ key: p.name, value: p.value }))));
      setPaths(Array.isArray(r?.paths) ? r.paths : []);
    } catch (e) {
      setPaths(null);
      setDiscoverErr(errorMessage(e));
    } finally {
      setDiscovering(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!integrationId || !capability) return setErr("Escolha a integração e a capacidade.");
    if (!path.trim()) return setErr("Escolha o valor (caminho) a acompanhar.");
    if (!name.trim()) return setErr("Informe o nome do indicador.");
    let alert: IndicatorCreate["alert"] = null;
    if (alertOn) {
      const v = Number(alertValue);
      if (alertValue.trim() === "" || !Number.isFinite(v)) return setErr("Informe um número válido para o limite do alerta.");
      alert = { op: alertOp, value: v };
    }
    if (!cron.trim() || cron.trim().split(/\s+/).length !== 5) return setErr("A expressão cron deve ter 5 campos.");
    let max_age_minutes: number | undefined;
    if (maxAge.trim()) {
      max_age_minutes = Number(maxAge);
      if (!Number.isInteger(max_age_minutes) || max_age_minutes <= 0) return setErr("A idade máxima deve ser um número inteiro de minutos maior que zero.");
    }
    const p = rowsToParams(params.map((r) => ({ key: r.name, value: r.value })));
    setSaving(true);
    setErr(null);
    try {
      const created = await api.createIndicator({
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        unit,
        integration_id: integrationId,
        capability,
        ...(Object.keys(p).length ? { params: p } : {}),
        path: path.trim(),
        direction,
        alert,
        refresh_cron: cron.trim(),
        ...(max_age_minutes !== undefined ? { max_age_minutes } : {}),
      });
      onCreated(created);
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  const sectionTitle = "mb-3 text-xs font-medium uppercase tracking-wider text-subtle";

  return (
    <Card className="mb-4" title="Novo indicador" description="Um indicador acompanha um valor numérico lido de uma integração (somente leitura). O valor é validado por uma consulta real ao salvar.">
      <form onSubmit={submit} className="space-y-5">
        <fieldset className="rounded-md border border-line p-4">
          <legend className="sr-only">Fonte</legend>
          <div className={sectionTitle}>1 · Fonte dos dados</div>
          {integrations.error && <InlineError message={`Não foi possível carregar as integrações: ${integrations.error}`} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Integração">
              <Select
                value={integrationId}
                onChange={(e) => {
                  setIntegrationId(e.target.value);
                  setCapability("");
                  setPath("");
                  resetDiscovery();
                }}
                disabled={integrations.loading}
              >
                <option value="">{integrations.loading ? "Carregando…" : "Selecione"}</option>
                {(integrations.data ?? []).map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                    {it.enabled === false ? " (desativada)" : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Capacidade (leitura)" hint={detail.error ? `Erro ao carregar capacidades: ${detail.error}` : integrationId && detail.data && caps.length === 0 ? "Esta integração não tem capacidades de leitura ativas." : undefined}>
              <Select
                value={capability}
                onChange={(e) => {
                  setCapability(e.target.value);
                  setPath("");
                  resetDiscovery();
                }}
                disabled={!integrationId || detail.loading || caps.length === 0}
              >
                <option value="">{!integrationId ? "Escolha a integração" : detail.loading ? "Carregando…" : "Selecione"}</option>
                {caps.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                    {c.description ? ` — ${c.description}` : ""}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">Parâmetros (opcional)</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => setParams((ps) => [...ps, newParam()])}>
                <Icon name="plus" className="h-3.5 w-3.5" />
                Adicionar parâmetro
              </Button>
            </div>
            {params.length === 0 ? (
              <p className="text-xs text-subtle">Sem parâmetros. Números e true/false são interpretados automaticamente.</p>
            ) : (
              <ul className="space-y-2">
                {params.map((p, i) => (
                  <li key={p.key} className="flex gap-2">
                    <Input value={p.name} onChange={(e) => updateParam(p.key, { name: e.target.value })} placeholder="chave" className="font-mono" aria-label={`Chave do parâmetro ${i + 1}`} spellCheck={false} />
                    <Input value={p.value} onChange={(e) => updateParam(p.key, { value: e.target.value })} placeholder="valor" aria-label={`Valor do parâmetro ${i + 1}`} />
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remover parâmetro ${i + 1}`}
                      onClick={() => {
                        setParams((ps) => ps.filter((x) => x.key !== p.key));
                        resetDiscovery();
                      }}
                    >
                      <Icon name="x" className="h-3.5 w-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </fieldset>

        <fieldset className="rounded-md border border-line p-4">
          <legend className="sr-only">Valor</legend>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium uppercase tracking-wider text-subtle">2 · Valor a acompanhar</div>
            <Button type="button" size="sm" onClick={discover} loading={discovering} disabled={!integrationId || !capability}>
              <Icon name="search" className="h-3.5 w-3.5" />
              Descobrir valores
            </Button>
          </div>
          <InlineError message={discoverErr} />
          {paths && paths.length === 0 && <p className="text-sm text-subtle">A consulta não retornou nenhum valor numérico. Ajuste os parâmetros ou informe o caminho manualmente.</p>}
          {paths && paths.length > 0 && (
            <div className="mb-3 max-h-64 overflow-y-auto rounded-md border border-line bg-surface-2 p-1" role="radiogroup" aria-label="Valores numéricos encontrados">
              {paths.map((p) => (
                <label key={p.path} className={`flex cursor-pointer items-center justify-between gap-3 rounded px-2 py-1.5 text-sm hover:bg-surface-3 ${path === p.path ? "bg-surface-3" : ""}`}>
                  <span className="flex min-w-0 items-center gap-2">
                    <input type="radio" name="indicator-path" checked={path === p.path} onChange={() => setPath(p.path)} className="accent-[var(--brand)]" />
                    <code className="truncate font-mono text-xs text-fg">{p.path}</code>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted">{fmtValue(p.value, "")}</span>
                </label>
              ))}
            </div>
          )}
          <Field label="Caminho" hint="Caminho com pontos até o número no resultado, ex.: comercial.leads_novos_7d. Valores acima são da consulta ao vivo de agora.">
            <Input value={path} onChange={(e) => setPath(e.target.value)} className="font-mono" spellCheck={false} placeholder="secao.campo" />
          </Field>
        </fieldset>

        <fieldset className="rounded-md border border-line p-4">
          <legend className="sr-only">Detalhes</legend>
          <div className={sectionTitle}>3 · Detalhes</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nome">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Ex.: Leads novos (7 dias)" />
            </Field>
            <Field label="Descrição (opcional)">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
            </Field>
            <UnitField value={unit} onChange={setUnit} />
            <Field label="Direção desejada">
              <Select value={direction} onChange={(e) => setDirection(e.target.value as "up" | "down")}>
                <option value="up">{DIRECTION_LABEL.up}</option>
                <option value="down">{DIRECTION_LABEL.down}</option>
              </Select>
            </Field>
            <RefreshField value={cron} onChange={setCron} />
            <Field label="Idade máxima (minutos, opcional)" hint="Leituras mais antigas que isso são marcadas como desatualizadas.">
              <Input type="number" min={1} step={1} value={maxAge} onChange={(e) => setMaxAge(e.target.value)} placeholder="Padrão do servidor" />
            </Field>
            <div className="sm:col-span-2">
              <AlertField enabled={alertOn} onEnabled={setAlertOn} op={alertOp} onOp={setAlertOp} value={alertValue} onValue={setAlertValue} />
            </div>
          </div>
        </fieldset>

        <InlineError message={err} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Criar indicador
          </Button>
        </div>
      </form>
    </Card>
  );
}
