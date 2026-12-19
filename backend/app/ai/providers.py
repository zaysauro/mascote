"""LLM provider abstraction. Internal message format = Anthropic-style content blocks:
  {"role": "user"|"assistant", "content": str | [ {type:text|tool_use|tool_result, ...} ]}
Providers: anthropic (official SDK), ollama (local HTTP), mock (deterministic, offline)."""
from __future__ import annotations

import json
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

from app.core.config import get_settings

# USD per 1M tokens (input, output). Unknown models are metered at 0 and flagged in logs.
PRICING: dict[str, tuple[float, float]] = {
    "claude-opus-5-5": (4.0, 20.0),
    "claude-sonnet-5-5": (2.0, 10.0),
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-fable-5-2": (8.0, 40.0),
}


@dataclass
class ToolSpec:
    name: str
    description: str
    input_schema: dict


@dataclass
class LLMResult:
    content: list[dict]                  # normalized blocks: text / tool_use
    stop_reason: str                     # end_turn | tool_use | max_tokens | refusal | error
    provider: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: int = 0
    raw_content: Any = None              # provider-native content to append back verbatim

    @property
    def text(self) -> str:
        return "\n".join(b["text"] for b in self.content if b["type"] == "text").strip()

    @property
    def tool_uses(self) -> list[dict]:
        return [b for b in self.content if b["type"] == "tool_use"]

    @property
    def cost_usd(self) -> float:
        p_in, p_out = PRICING.get(self.model, (0.0, 0.0))
        return round(self.input_tokens * p_in / 1e6 + self.output_tokens * p_out / 1e6, 6)


class LLMProvider(Protocol):
    name: str
    model: str

    def generate(self, system: str, messages: list[dict], tools: list[ToolSpec]) -> LLMResult: ...


class AnthropicProvider:
    """Claude via the official SDK. Credentials come from ANTHROPIC_API_KEY or `ant auth login`."""
    name = "anthropic"

    def __init__(self, model: str | None = None):
        import anthropic
        self.model = model or get_settings().anthropic_model
        # Bounded below the worker lock timeout so a slow call cannot outlive the task lock.
        self._client = anthropic.Anthropic(timeout=240.0, max_retries=2)

    def generate(self, system: str, messages: list[dict], tools: list[ToolSpec]) -> LLMResult:
        t0 = time.monotonic()
        # Server-side fallback: if a safety classifier refuses, the API retries on a fallback model.
        resp = self._client.beta.messages.create(
            model=self.model, max_tokens=16000, system=system, messages=messages,
            tools=[{"name": t.name, "description": t.description, "input_schema": t.input_schema}
                   for t in tools],
            output_config={"effort": "medium"},
            betas=["server-side-fallback-2026-07-01"], fallbacks="default",
        )
        blocks: list[dict] = []
        for b in resp.content:
            if b.type == "text":
                blocks.append({"type": "text", "text": b.text})
            elif b.type == "tool_use":
                blocks.append({"type": "tool_use", "id": b.id, "name": b.name, "input": dict(b.input)})
        return LLMResult(content=blocks, stop_reason=resp.stop_reason or "end_turn", provider=self.name,
                         model=getattr(resp, "model", None) or self.model, input_tokens=resp.usage.input_tokens,
                         output_tokens=resp.usage.output_tokens,
                         latency_ms=int((time.monotonic() - t0) * 1000),
                         raw_content=[b.model_dump(exclude_none=True) for b in resp.content])


class OllamaProvider:
    """Local models through Ollama's /api/chat (tool calling supported by recent models)."""
    name = "ollama"

    def __init__(self, model: str | None = None, base_url: str | None = None):
        s = get_settings()
        self.model = model or s.ollama_model
        self.base_url = (base_url or s.ollama_url).rstrip("/")

    @staticmethod
    def _to_ollama(system: str, messages: list[dict]) -> list[dict]:
        out = [{"role": "system", "content": system}]
        for m in messages:
            if isinstance(m["content"], str):
                out.append({"role": m["role"], "content": m["content"]})
                continue
            text = "\n".join(b.get("text", "") for b in m["content"] if b["type"] == "text")
            calls = [{"function": {"name": b["name"], "arguments": b["input"]}}
                     for b in m["content"] if b["type"] == "tool_use"]
            if m["role"] == "assistant":
                out.append({"role": "assistant", "content": text, **({"tool_calls": calls} if calls else {})})
            for b in m["content"]:
                if b["type"] == "tool_result":
                    out.append({"role": "tool", "content": b["content"]})
            if m["role"] == "user" and text:
                out.append({"role": "user", "content": text})
        return out

    def generate(self, system: str, messages: list[dict], tools: list[ToolSpec]) -> LLMResult:
        t0 = time.monotonic()
        payload = {"model": self.model, "stream": False, "messages": self._to_ollama(system, messages),
                   "tools": [{"type": "function", "function": {"name": t.name, "description": t.description,
                                                               "parameters": t.input_schema}} for t in tools]}
        r = httpx.post(f"{self.base_url}/api/chat", json=payload, timeout=120)
        r.raise_for_status()
        data = r.json()
        msg = data.get("message", {})
        blocks: list[dict] = []
        if msg.get("content"):
            blocks.append({"type": "text", "text": msg["content"]})
        for c in msg.get("tool_calls") or []:
            fn = c.get("function", {})
            args = fn.get("arguments") or {}
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except json.JSONDecodeError:
                    args = {}
            blocks.append({"type": "tool_use", "id": f"call_{uuid.uuid4().hex[:12]}",
                           "name": fn.get("name", ""), "input": args})
        stop = "tool_use" if any(b["type"] == "tool_use" for b in blocks) else "end_turn"
        return LLMResult(content=blocks, stop_reason=stop, provider=self.name, model=self.model,
                         input_tokens=data.get("prompt_eval_count", 0), output_tokens=data.get("eval_count", 0),
                         latency_ms=int((time.monotonic() - t0) * 1000))


@dataclass
class MockProvider:
    """Deterministic offline provider for development and tests. Picks tools by keyword, then
    summarizes the tool results verbatim. It never fabricates numbers: all figures come from tools."""
    name: str = "mock"
    model: str = "mock-1"
    rules: list[tuple[str, str, dict]] = field(default_factory=lambda: [
        (r"como est[aá]|indicador|kpi|vendas|leads?|convers|empresa hoje|resultado|financeir|aten[cç][aã]o",
         "get_business_metrics", {}),
        (r"pend[eê]nci|tarefa|atrasad|delegad", "list_tasks", {}),
        (r"pol[ií]tica|processo|documento|regra|procedimento|manual", "search_memory", {"_query": True}),
        (r"(crie|criar|registre|delegue)\b.*tarefa", "create_task", {"_task": True}),
        (r"envie|notifique|whatsapp|mensagem para", "send_notification", {"_notify": True}),
    ])

    def generate(self, system: str, messages: list[dict], tools: list[ToolSpec]) -> LLMResult:
        last = messages[-1]
        available = {t.name for t in tools}
        if isinstance(last["content"], str) and "<report_data>" in last["content"]:
            return self._done(_mock_report_analysis(last["content"]))
        if isinstance(last["content"], list) and any(b["type"] == "tool_result" for b in last["content"]):
            parts = ["**[Modo demonstração — provedor mock]** Resultado das consultas:"]
            for b in last["content"]:
                if b["type"] == "tool_result":
                    parts.append(_format_tool_result(b["content"]))
            return self._done(parts)
        text = last["content"] if isinstance(last["content"], str) else " ".join(
            b.get("text", "") for b in last["content"] if b["type"] == "text")
        low = text.lower()
        calls = []
        for pattern, tool, opts in self.rules:
            if tool in available and re.search(pattern, low):
                inp: dict = {}
                if opts.get("_query"):
                    inp = {"query": text[:200]}
                if opts.get("_task"):
                    inp = {"title": text[:120], "description": text}
                if opts.get("_notify"):
                    inp = {"message": text[:500], "channel": "dashboard"}
                calls.append({"type": "tool_use", "id": f"mock_{uuid.uuid4().hex[:10]}",
                              "name": tool, "input": inp})
        if calls:
            return LLMResult(content=calls, stop_reason="tool_use", provider=self.name, model=self.model)
        return self._done(["**[Modo demonstração — provedor mock]** Não identifiquei uma consulta "
                           "que eu possa responder com dados reais. Pergunte sobre indicadores, "
                           "pendências, tarefas ou documentos da empresa."])

    def _done(self, parts: list[str]) -> LLMResult:
        return LLMResult(content=[{"type": "text", "text": "\n".join(parts)}], stop_reason="end_turn",
                         provider=self.name, model=self.model)


def _mock_report_analysis(content: str) -> list[str]:
    """Deterministic analysis for reports in demo mode: only restates values present in the data."""
    m = re.search(r"<report_data>\s*(.*?)\s*</report_data>", content, re.S)
    try:
        doc = json.loads(m.group(1)) if m else {}
    except json.JSONDecodeError:
        doc = {}
    rows = doc.get("rows", []) if isinstance(doc, dict) else []
    parts = ["**[Modo demonstração — provedor mock]** Leitura automática dos dados do relatório:"]
    alerts = [r for r in rows if r.get("alert")]
    stale = [r for r in rows if r.get("stale")]
    moved = [r for r in rows if r.get("delta_pct") not in (None, 0)]
    if alerts:
        parts.append("- Em alerta: " + ", ".join(f"{r['name']} ({r['value']}{r.get('unit') or ''})" for r in alerts))
    if moved:
        parts.append("- Variações: " + ", ".join(f"{r['name']} {r['delta_pct']:+}%" for r in moved))
    else:
        parts.append("- Nenhuma variação registrada em relação ao período anterior disponível.")
    if stale:
        parts.append("- Atenção: dados desatualizados em " + ", ".join(r["name"] for r in stale) + ".")
    if any(r.get("fictitious") for r in rows):
        parts.append("- Os dados são fictícios (demonstração).")
    return parts


def _format_tool_result(content: str) -> str:
    """Readable rendering of a tool result for the mock provider (values copied verbatim)."""
    m = re.search(r"<tool_output[^>]*>\s*(.*?)\s*</tool_output>", content, re.S)
    if not m:
        return f"\n- {content[:500]}"
    try:
        payload = json.loads(m.group(1))
    except json.JSONDecodeError:
        return f"\n```\n{m.group(1)[:2000]}\n```"
    lines = [f"\n**Fonte:** {payload.get('source')} · **Período:** {payload.get('period') or 'n/d'} · "
             f"**Consulta:** {payload.get('fetched_at')}"]
    data = payload.get("data")
    if isinstance(data, dict):
        for k, v in data.items():
            if isinstance(v, dict):
                lines.append(f"- **{k}**: " + ", ".join(f"`{ik}` = {iv}" for ik, iv in v.items()))
            else:
                lines.append(f"- `{k}`: {v}")
    elif isinstance(data, list):
        if not data:
            lines.append("- Nenhum registro encontrado.")
        for item in data[:20]:
            if isinstance(item, dict):
                label = item.get("title") or item.get("name") or item.get("id")
                extra = item.get("status") or item.get("snippet") or ""
                lines.append(f"- {label}" + (f" — {extra}" if extra else ""))
            else:
                lines.append(f"- {item}")
    return "\n".join(lines)


def get_provider(name: str | None = None, model: str | None = None) -> LLMProvider:
    name = name or get_settings().default_provider
    if name == "anthropic":
        return AnthropicProvider(model)
    if name == "ollama":
        return OllamaProvider(model)
    if name == "mock":
        return MockProvider()
    raise ValueError(f"unknown provider: {name}")
