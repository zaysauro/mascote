"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Icon } from "@/components/Icon";
import { Select } from "@/components/Input";
import { Markdown } from "@/components/Markdown";
import { ErrorState, InlineError, Loading, Spinner } from "@/components/States";
import { api, errorMessage, type ChatResponse, type PendingApproval, type ToolCall } from "@/lib/api";
import { DEFAULT_PRODUCT_NAME } from "@/lib/branding";
import { fmtDateTime, fmtInt, fmtMs, fmtTime, fmtUsd } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useSession } from "@/lib/session";

interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at?: string;
  tool_calls?: ToolCall[] | null;
  meta?: Pick<ChatResponse, "provider" | "model" | "usage" | "latency_ms">;
  pending_approvals?: PendingApproval[];
}

function Sources({ calls, tz }: { calls: ToolCall[]; tz: string }) {
  if (!calls.length) return null;
  return (
    <div className="mt-3 rounded-md border border-line bg-surface-2/60">
      <div className="border-b border-line px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-subtle">Fontes consultadas</div>
      <ul className="divide-y divide-line">
        {calls.map((c, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${c.ok ? "bg-emerald-400" : "bg-red-400"}`} title={c.ok ? "ok" : "falhou"} />
            <code className="font-mono text-fg">{c.tool}</code>
            <span className="text-muted">{c.source || "—"}</span>
            <span className="ml-auto text-subtle">{fmtTime(c.fetched_at, tz)}</span>
            {c.summary && <span className="w-full pl-4 text-subtle">{c.summary}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Approvals({ items }: { items: PendingApproval[] }) {
  if (!items.length) return null;
  return (
    <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-amber-400">
        <Icon name="lock" className="h-3.5 w-3.5" />
        Ações aguardando aprovação
      </div>
      <ul className="space-y-1 text-sm">
        {items.map((a) => (
          <li key={a.task_id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-fg">{a.title}</span>
            <span className="flex items-center gap-2">
              <Badge tone="warning">Nível {a.level}</Badge>
              <Link href="/tarefas" className="text-xs text-accent hover:underline">
                Ver em Tarefas
              </Link>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AssistantPage() {
  const { session, can } = useSession();
  const tz = session.tenant.timezone;
  const assistantName = session.tenant.branding.assistant_name || DEFAULT_PRODUCT_NAME;

  const convs = useAsync(() => api.conversations());
  const agents = useAsync(() => api.agents(), [], can("agents.read"));

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string>("");
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [msgsError, setMsgsError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const loadSeq = useRef(0);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, sending]);

  async function loadMessages(id: string) {
    const seq = ++loadSeq.current;
    setLoadingMsgs(true);
    setMsgsError(null);
    try {
      const ms = await api.conversationMessages(id);
      if (seq === loadSeq.current) setMessages(ms);
    } catch (e) {
      if (seq === loadSeq.current) setMsgsError(errorMessage(e));
    } finally {
      if (seq === loadSeq.current) setLoadingMsgs(false);
    }
  }

  function selectConversation(id: string | null) {
    setConversationId(id);
    setSendError(null);
    setShowList(false);
    setMessages([]);
    if (id) void loadMessages(id);
    else {
      loadSeq.current++;
      setLoadingMsgs(false);
      setMsgsError(null);
    }
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    setSendError(null);
    setInput("");
    const tempId = `local-${Date.now()}`;
    setMessages((ms) => [...ms, { id: tempId, role: "user", content: text, created_at: new Date().toISOString() }]);
    setSending(true);
    try {
      const res = await api.chat({
        message: text,
        conversation_id: conversationId ?? undefined,
        agent_id: agentId || undefined,
      });
      setMessages((ms) => [
        ...ms,
        {
          id: res.message_id,
          role: "assistant",
          content: res.reply,
          created_at: new Date().toISOString(),
          tool_calls: res.tool_calls,
          pending_approvals: res.pending_approvals,
          meta: { provider: res.provider, model: res.model, usage: res.usage, latency_ms: res.latency_ms },
        },
      ]);
      if (res.conversation_id !== conversationId) setConversationId(res.conversation_id);
      convs.reload();
    } catch (err) {
      setSendError(errorMessage(err));
      setMessages((ms) => ms.filter((m) => m.id !== tempId));
      setInput(text);
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  const conversationList = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
        <span className="text-xs font-medium uppercase tracking-wider text-subtle">Conversas</span>
        <Button size="sm" variant="ghost" onClick={() => selectConversation(null)}>
          <Icon name="plus" className="h-3.5 w-3.5" />
          Nova
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto p-1.5">
        {convs.loading && !convs.data ? (
          <Loading />
        ) : convs.error && !convs.data ? (
          <ErrorState message={convs.error} onRetry={convs.reload} />
        ) : !convs.data?.length ? (
          <p className="px-2 py-6 text-center text-xs text-subtle">Nenhuma conversa ainda.</p>
        ) : (
          <ul className="space-y-0.5">
            {convs.data.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => selectConversation(c.id)}
                  className={`w-full rounded-md px-2.5 py-2 text-left transition-colors ${
                    c.id === conversationId ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"
                  }`}
                >
                  <div className="truncate text-sm">{c.title || "Sem título"}</div>
                  <div className="text-[11px] text-subtle">{fmtDateTime(c.updated_at, tz)}</div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  return (
    <div className="-my-2 flex h-[calc(100dvh-7.5rem)] min-h-[480px] overflow-hidden rounded-lg border border-line bg-surface md:h-[calc(100dvh-4rem)] lg:h-[calc(100dvh-5rem)]">
      <aside className="hidden w-64 shrink-0 border-r border-line lg:block">{conversationList}</aside>

      {showList && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowList(false)} />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-line bg-surface">{conversationList}</div>
        </div>
      )}

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <button onClick={() => setShowList(true)} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg lg:hidden" aria-label="Conversas">
            <Icon name="list" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{assistantName}</div>
            <div className="truncate text-[11px] text-subtle">
              {conversationId ? convs.data?.find((c) => c.id === conversationId)?.title || "Conversa" : "Nova conversa"}
            </div>
          </div>
          {can("agents.read") && agents.data && agents.data.length > 0 && (
            <Select
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
              className="!h-8 w-auto max-w-[12rem] text-xs"
              aria-label="Agente"
              disabled={!!conversationId}
              title={conversationId ? "O agente é definido no início da conversa" : "Escolher agente"}
            >
              <option value="">Assistente padrão</option>
              {agents.data
                .filter((a) => a.is_active)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </Select>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-4 py-6">
          {loadingMsgs ? (
            <Loading label="Carregando mensagens…" />
          ) : msgsError ? (
            <ErrorState message={msgsError} onRetry={() => conversationId && loadMessages(conversationId)} />
          ) : messages.length === 0 && !sending ? (
            <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-brand text-brand-fg">
                <Icon name="sparkle" className="h-5 w-5" />
              </div>
              <h2 className="text-base font-medium">Como posso ajudar?</h2>
              <p className="mt-1 text-sm text-muted">
                Pergunte sobre a operação, documentos da memória ou peça uma tarefa. Ações sensíveis passam por aprovação.
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-6">
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-surface-3 px-4 py-2.5 text-sm text-fg">{m.content}</div>
                  </div>
                ) : (
                  <div key={m.id} className="flex gap-3">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand text-[11px] font-bold text-brand-fg">
                      {assistantName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <Markdown text={m.content} />
                      {m.tool_calls && m.tool_calls.length > 0 && <Sources calls={m.tool_calls} tz={tz} />}
                      {m.pending_approvals && <Approvals items={m.pending_approvals} />}
                      {m.meta ? (
                        <div className="mt-2 text-[11px] text-subtle">
                          {m.meta.provider} · {m.meta.model} · {fmtInt(m.meta.usage?.input_tokens)} in / {fmtInt(m.meta.usage?.output_tokens)} out ·{" "}
                          {fmtUsd(m.meta.usage?.cost_usd)} · {fmtMs(m.meta.latency_ms)}
                        </div>
                      ) : (
                        m.created_at && <div className="mt-2 text-[11px] text-subtle">{fmtDateTime(m.created_at, tz)}</div>
                      )}
                    </div>
                  </div>
                ),
              )}
              {sending && (
                <div className="flex items-center gap-2 pl-10 text-sm text-muted">
                  <Spinner className="h-3.5 w-3.5" />
                  {assistantName} está trabalhando…
                </div>
              )}
              <div ref={endRef} />
            </div>
          )}
        </div>

        <form onSubmit={send} className="border-t border-line p-3">
          <div className="mx-auto max-w-3xl space-y-2">
            <InlineError message={sendError} />
            <div className="flex items-end gap-2 rounded-lg border border-line bg-surface-2 p-2 focus-within:border-brand">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                placeholder={`Mensagem para ${assistantName}…`}
                className="max-h-40 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-fg placeholder:text-subtle focus:outline-none"
                aria-label="Mensagem"
              />
              <Button type="submit" variant="primary" size="md" disabled={!input.trim()} loading={sending} aria-label="Enviar">
                {!sending && <Icon name="send" className="h-4 w-4" />}
              </Button>
            </div>
            <p className="text-center text-[11px] text-subtle">Enter envia · Shift+Enter quebra linha</p>
          </div>
        </form>
      </section>
    </div>
  );
}
