"use client";

import { useState, type FormEvent } from "react";
import { api, errorMessage, type NotificationPolicy } from "@/lib/api";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Card } from "./Card";
import { Field, Input, Select } from "./Input";
import { ErrorState, InlineError, InlineSuccess, Loading } from "./States";
import { Toggle } from "./Toggle";

const TITLE = "Notificações";
const DESCRIPTION = "Política de entrega para canais externos (WhatsApp, e-mail). Notificações críticas ignoram o horário de silêncio.";
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function NotificationPolicyCard() {
  const { data, error, loading, reload } = useAsync(() => api.getNotificationPolicy());
  if (!data) {
    return (
      <Card className="mt-4" title={TITLE} description={DESCRIPTION}>
        {error ? <ErrorState message={error} onRetry={reload} /> : loading ? <Loading /> : null}
      </Card>
    );
  }
  return <PolicyEditor initial={data} />;
}

function PolicyEditor({ initial }: { initial: NotificationPolicy }) {
  const { can } = useSession();
  const integrations = useAsync(() => api.integrations(), [], can("integrations.read") || can("integrations.manage"));
  const whatsapp = (integrations.data ?? []).filter((i) => i.kind === "whatsapp_evolution");

  const [quietOn, setQuietOn] = useState(!!initial.quiet_hours);
  const [start, setStart] = useState(initial.quiet_hours?.start ?? "22:00");
  const [end, setEnd] = useState(initial.quiet_hours?.end ?? "07:00");
  const [maxPerHour, setMaxPerHour] = useState(String(initial.max_per_user_per_hour ?? ""));
  const [waId, setWaId] = useState(initial.whatsapp_integration_id ?? "");
  const [emailMode, setEmailMode] = useState(initial.email_mode ?? "dry_run");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setOk(null);
    if (quietOn && (!TIME_RE.test(start) || !TIME_RE.test(end))) return setErr("Use o formato HH:MM para o horário de silêncio.");
    const max = Number(maxPerHour);
    if (!Number.isInteger(max) || max < 1) return setErr("O limite por usuário deve ser um número inteiro maior que zero.");
    setSaving(true);
    setErr(null);
    try {
      const payload: NotificationPolicy = {
        quiet_hours: quietOn ? { start, end } : null,
        max_per_user_per_hour: max,
        whatsapp_integration_id: waId || null,
        email_mode: emailMode,
      };
      const res = await api.putNotificationPolicy(payload);
      if (res && typeof res === "object") {
        setQuietOn(!!res.quiet_hours);
        if (res.quiet_hours) {
          setStart(res.quiet_hours.start);
          setEnd(res.quiet_hours.end);
        }
        if (res.max_per_user_per_hour != null) setMaxPerHour(String(res.max_per_user_per_hour));
        setWaId(res.whatsapp_integration_id ?? "");
        if (res.email_mode) setEmailMode(res.email_mode);
      }
      setOk("Política de notificações salva.");
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mt-4" title={TITLE} description={DESCRIPTION}>
      <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <div className="flex items-start justify-between gap-4 rounded-md border border-line bg-surface-2 px-3 py-2.5 sm:col-span-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted">Horário de silêncio</div>
            <div className="mt-0.5 text-xs text-subtle">Mensagens externas nesse intervalo ficam adiadas até o fim dele.</div>
          </div>
          <Toggle checked={quietOn} onChange={setQuietOn} label="Horário de silêncio" disabled={saving} />
        </div>
        {quietOn && (
          <>
            <Field label="Início">
              <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
            </Field>
            <Field label="Fim">
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
            </Field>
          </>
        )}
        <Field label="Máximo por usuário por hora" hint="Acima disso, novas mensagens externas são descartadas com o motivo registrado.">
          <Input type="number" min={1} step={1} value={maxPerHour} onChange={(e) => setMaxPerHour(e.target.value)} />
        </Field>
        <Field
          label="Integração de WhatsApp"
          hint={
            integrations.error
              ? `Não foi possível carregar as integrações: ${integrations.error}`
              : integrations.data && whatsapp.length === 0
                ? "Nenhuma integração WhatsApp (Evolution) cadastrada."
                : undefined
          }
        >
          <Select value={waId} onChange={(e) => setWaId(e.target.value)} disabled={integrations.loading}>
            <option value="">{integrations.loading ? "Carregando…" : "Nenhuma (WhatsApp desativado)"}</option>
            {whatsapp.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
                {i.enabled ? "" : " (desativada)"}
              </option>
            ))}
            {waId && !whatsapp.some((i) => i.id === waId) && <option value={waId}>Integração atual ({waId.slice(0, 8)})</option>}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <div className="text-xs font-medium text-muted">Modo de e-mail</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted">
            <Badge tone="warning">{emailMode === "dry_run" ? "Simulação (dry-run)" : emailMode}</Badge>
            <span className="text-xs text-subtle">Nenhum e-mail sai do sistema; as mensagens ficam registradas como simuladas.</span>
          </div>
        </div>
        <div className="space-y-2 sm:col-span-2">
          <InlineError message={err} />
          <InlineSuccess message={ok} />
          <Button type="submit" variant="primary" loading={saving}>
            Salvar política
          </Button>
        </div>
      </form>
    </Card>
  );
}
