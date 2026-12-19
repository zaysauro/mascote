"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { LineChart } from "@/components/Charts";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { DeltaLine, SnapshotBadges } from "@/components/IndicatorCard";
import { AlertField, RefreshField, UnitField } from "@/components/IndicatorForm";
import { Field, Input, Select } from "@/components/Input";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, InlineError, InlineSuccess, Loading } from "@/components/States";
import { api, errorMessage, type AlertOp, type Indicator, type IndicatorUpdate } from "@/lib/api";
import { describeCron } from "@/lib/automations";
import { describeAlert, DIRECTION_LABEL, fmtValue } from "@/lib/bi";
import { compactJson, fmtDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

const PERIODS = [7, 30, 90] as const;

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-surface-2 p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 break-words text-sm text-fg">{children}</dd>
    </div>
  );
}

function EditCard({ ind, onSaved, onCancel }: { ind: Indicator; onSaved: (i: Partial<Indicator>) => void; onCancel: () => void }) {
  const [name, setName] = useState(ind.name);
  const [description, setDescription] = useState(ind.description ?? "");
  const [unit, setUnit] = useState(ind.unit ?? "");
  const [direction, setDirection] = useState<"up" | "down">(ind.direction === "down" ? "down" : "up");
  const [alertOn, setAlertOn] = useState(!!ind.alert);
  const [alertOp, setAlertOp] = useState<AlertOp>(ind.alert?.op ?? ">");
  const [alertValue, setAlertValue] = useState(ind.alert ? String(ind.alert.value) : "");
  const [cron, setCron] = useState(ind.refresh_cron ?? "0 * * * *");
  const [maxAge, setMaxAge] = useState(ind.max_age_minutes != null ? String(ind.max_age_minutes) : "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErr("Informe o nome.");
    let alert: IndicatorUpdate["alert"] = null;
    if (alertOn) {
      const v = Number(alertValue);
      if (alertValue.trim() === "" || !Number.isFinite(v)) return setErr("Informe um número válido para o limite do alerta.");
      alert = { op: alertOp, value: v };
    }
    if (cron.trim().split(/\s+/).length !== 5) return setErr("A expressão cron deve ter 5 campos.");
    const body: IndicatorUpdate = { name: name.trim(), description: description.trim(), unit, direction, alert, refresh_cron: cron.trim() };
    if (maxAge.trim()) {
      const n = Number(maxAge);
      if (!Number.isInteger(n) || n <= 0) return setErr("A idade máxima deve ser um número inteiro de minutos maior que zero.");
      body.max_age_minutes = n;
    }
    setSaving(true);
    setErr(null);
    try {
      const updated = await api.updateIndicator(ind.id, body);
      onSaved(updated && typeof updated === "object" ? updated : (body as Partial<Indicator>));
    } catch (e2) {
      setErr(errorMessage(e2));
      setSaving(false);
    }
  }

  return (
    <Card className="mb-4" title="Editar indicador" description="A fonte (integração, capacidade e caminho) não é alterada aqui.">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
        </Field>
        <Field label="Descrição">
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
        <Field label="Idade máxima (minutos)" hint="Leituras mais antigas são marcadas como desatualizadas.">
          <Input type="number" min={1} step={1} value={maxAge} onChange={(e) => setMaxAge(e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <AlertField enabled={alertOn} onEnabled={setAlertOn} op={alertOp} onOp={setAlertOp} value={alertValue} onValue={setAlertValue} />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <InlineError message={err} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" loading={saving}>
              Salvar
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}

export default function IndicatorDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const canManage = can("reports.manage");
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [seriesTick, setSeriesTick] = useState(0);
  const { data, error, loading, reload, setData } = useAsync(() => api.indicator(id), [id]);
  const series = useAsync(() => api.indicatorSeries(id, days), [id, days, seriesTick]);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const u = await api.refreshIndicator(id);
      if (u && typeof u === "object") setData(() => u);
      setSeriesTick((t) => t + 1);
      setNotice("Valor atualizado com uma consulta ao vivo.");
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <Link href="/relatorios" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      ← Relatórios
    </Link>
  );

  if (!data) {
    return (
      <>
        {back}
        <PageHeader title="Indicador" />
        <Card>{error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : <EmptyState title="Indicador não encontrado" />}</Card>
      </>
    );
  }

  const ind = data;
  const latest = ind.latest ?? null;
  const hasValue = latest && typeof latest.value === "number" && Number.isFinite(latest.value);
  const points = series.data ?? [];

  return (
    <>
      {back}
      <PageHeader
        title={ind.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {ind.description && <span>{ind.description}</span>}
            <SnapshotBadges stale={latest?.stale} fictitious={latest?.fictitious} alert={latest?.alert} />
          </span>
        }
        actions={
          <>
            {canManage && (
              <Button onClick={refresh} loading={busy}>
                {!busy && <Icon name="refresh" className="h-3.5 w-3.5" />}
                Atualizar valor
              </Button>
            )}
            {canManage && !editing && (
              <Button variant="ghost" onClick={() => setEditing(true)}>
                Editar
              </Button>
            )}
          </>
        }
      />

      {(actionError || notice || error) && (
        <div className="mb-4 space-y-2">
          <InlineError message={actionError} />
          <InlineSuccess message={notice} />
          {error && <InlineError message={`Falha ao atualizar: ${error}. Exibindo os últimos dados recebidos.`} />}
        </div>
      )}

      {latest?.stale && (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-400" role="status">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          Desatualizado: a última leitura ({fmtDateTime(latest.captured_at, tz)}) é mais antiga que o limite de {ind.max_age_minutes ?? "?"} minutos e não representa o valor atual.
        </p>
      )}
      {ind.last_error && (
        <p className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400" role="alert">
          <span className="font-medium">Última coleta falhou{ind.last_error_at ? ` em ${fmtDateTime(ind.last_error_at, tz)}` : ""}:</span> {ind.last_error}
        </p>
      )}

      {editing && (
        <EditCard
          ind={ind}
          onCancel={() => setEditing(false)}
          onSaved={(patch) => {
            setData((prev) => (prev ? { ...prev, ...patch } : prev));
            setEditing(false);
            setNotice("Alterações salvas.");
          }}
        />
      )}

      <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_2fr]">
        <Card title="Valor atual">
          {hasValue ? (
            <>
              <div className={`text-3xl font-semibold tabular-nums tracking-tight ${latest?.stale ? "text-muted" : "text-fg"}`}>{fmtValue(latest!.value, ind.unit)}</div>
              <div className="mt-1">
                <DeltaLine value={latest!.value} previous={ind.previous?.value} previousAt={ind.previous?.captured_at} direction={ind.direction} unit={ind.unit} tz={tz} />
              </div>
              {ind.previous && typeof ind.previous.value === "number" && (
                <div className="mt-1 text-xs text-subtle">
                  Anterior: {fmtValue(ind.previous.value, ind.unit)} em {fmtDateTime(ind.previous.captured_at, tz)}
                </div>
              )}
              <dl className="mt-4 space-y-1 text-xs text-subtle">
                <div>
                  <dt className="inline">Fonte: </dt>
                  <dd className="inline text-muted">{latest?.source || ind.integration_name || "—"}</dd>
                </div>
                <div>
                  <dt className="inline">Período: </dt>
                  <dd className="inline text-muted">{latest?.period || "—"}</dd>
                </div>
                <div>
                  <dt className="inline">Atualizado em: </dt>
                  <dd className={`inline ${latest?.stale ? "font-medium text-amber-400" : "text-muted"}`}>{fmtDateTime(latest?.captured_at, tz)}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="text-sm text-subtle">Sem leitura registrada ainda.</p>
          )}
        </Card>

        <Card
          title="Evolução"
          description="Cada ponto é uma coleta registrada. Passe o mouse para ver valor e horário."
          actions={
            <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="Período">
              {PERIODS.map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={days === p}
                  onClick={() => setDays(p)}
                  className={`rounded px-2 py-0.5 text-xs transition-colors ${days === p ? "bg-surface-3 text-fg" : "text-muted hover:text-fg"}`}
                >
                  {p} dias
                </button>
              ))}
            </div>
          }
        >
          {series.loading && !series.data ? (
            <Loading />
          ) : series.error ? (
            <ErrorState message={series.error} onRetry={series.reload} />
          ) : points.length === 0 ? (
            <EmptyState icon="chart" title="Sem coletas neste período" />
          ) : (
            <LineChart points={points} unit={ind.unit} threshold={ind.alert?.value ?? null} tz={tz} label={`${ind.name}: ${points.length} coletas nos últimos ${days} dias`} />
          )}
        </Card>
      </div>

      <Card title="Configuração">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Meta label="Integração">{ind.integration_name ?? ind.integration_id}</Meta>
          <Meta label="Capacidade">
            <code className="font-mono text-xs">{ind.capability}</code>
          </Meta>
          <Meta label="Caminho">
            <code className="font-mono text-xs">{ind.path}</code>
          </Meta>
          <Meta label="Parâmetros">{ind.params && Object.keys(ind.params).length ? <code className="font-mono text-xs">{compactJson(ind.params)}</code> : "—"}</Meta>
          <Meta label="Unidade">{ind.unit || "—"}</Meta>
          <Meta label="Direção">{DIRECTION_LABEL[ind.direction ?? "up"] ?? ind.direction}</Meta>
          <Meta label="Alerta">{describeAlert(ind.alert, ind.unit)}</Meta>
          <Meta label="Atualização">
            {ind.refresh_cron ? (
              <>
                {describeCron(ind.refresh_cron) ?? "Cron"} <code className="ml-1 font-mono text-xs text-muted">{ind.refresh_cron}</code>
              </>
            ) : (
              "—"
            )}
          </Meta>
          <Meta label="Idade máxima">{ind.max_age_minutes != null ? `${ind.max_age_minutes} min` : "—"}</Meta>
          <Meta label="Departamento">{ind.department_name ?? "—"}</Meta>
          <Meta label="Criado por">{ind.created_by_name ?? "—"}</Meta>
          <Meta label="Criado em">{fmtDateTime(ind.created_at, tz)}</Meta>
        </dl>
      </Card>
    </>
  );
}
