"""MCP client connector (Streamable HTTP transport: JSON-RPC 2.0 over POST, JSON or SSE replies).
The admin syncs the server's tool catalog into config["tools"]; new tools arrive DISABLED at level 3
(external tools are untrusted until an admin enables them). Only enabled tools become capabilities."""
from __future__ import annotations

import itertools
import json

import httpx

from .base import Capability, ConfigField, Connector, ConnectorError, ConnectorResult, Health
from .net import check_url

PROTOCOL = "2025-06-18"
TIMEOUT = 30
MAX_PAGES = 20
MAX_TEXT = 50_000


class McpConnector(Connector):
    kind = "mcp"
    label = "Servidor MCP (HTTP)"
    config_fields = [
        ConfigField("url", "URL do servidor MCP", "url", required=True),
        ConfigField("tools", "Catálogo de ferramentas (JSON)", "json",
                    help="Sincronizado do servidor; o admin habilita e define o nível de cada ferramenta"),
    ]
    secret_required = False
    secret_label = "Bearer token (opcional)"

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self._session_id: str | None = None
        self._ids = itertools.count(1)
        self._initialized = False

    # ---- transport ----
    def _headers(self) -> dict:
        h = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json",
             "MCP-Protocol-Version": PROTOCOL}
        if self._session_id:
            h["Mcp-Session-Id"] = self._session_id
        if self.secret:
            h["Authorization"] = f"Bearer {self.secret}"
        return h

    def _post(self, payload: dict) -> httpx.Response:
        url = self.config.get("url")
        if not isinstance(url, str) or not url:
            raise ConnectorError("mcp: URL não configurada")
        check_url(url)
        try:
            with self.http(TIMEOUT) as c:
                r = c.post(url, content=json.dumps(payload), headers=self._headers())
        except httpx.HTTPError as e:
            raise ConnectorError("mcp: falha de comunicação com o servidor") from e
        sid = r.headers.get("mcp-session-id")
        if sid:
            self._session_id = sid
        if r.status_code in (401, 403):
            raise ConnectorError("mcp: acesso não autorizado")
        if r.status_code >= 400:
            raise ConnectorError(f"mcp: erro HTTP {r.status_code}")
        return r

    @staticmethod
    def _parse(r: httpx.Response, req_id: int) -> dict:
        ctype = r.headers.get("content-type", "")
        msgs: list = []
        if "text/event-stream" in ctype:
            for event in r.text.replace("\r\n", "\n").split("\n\n"):
                data = "\n".join(line[5:].lstrip() for line in event.split("\n") if line.startswith("data:"))
                if not data:
                    continue
                try:
                    msgs.append(json.loads(data))
                except ValueError:
                    continue
        else:
            try:
                body = r.json()
            except ValueError as e:
                raise ConnectorError("mcp: resposta inválida do servidor") from e
            msgs = body if isinstance(body, list) else [body]
        for m in msgs:
            if isinstance(m, dict) and m.get("id") == req_id and ("result" in m or "error" in m):
                if m.get("error"):
                    err = m["error"] if isinstance(m["error"], dict) else {}
                    raise ConnectorError(f"mcp: {str(err.get('message', 'erro do servidor'))[:200]}")
                return m.get("result") or {}
        raise ConnectorError("mcp: resposta sem resultado correspondente")

    def _rpc(self, method: str, params: dict | None = None) -> dict:
        req_id = next(self._ids)
        payload = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            payload["params"] = params
        return self._parse(self._post(payload), req_id)

    def _notify(self, method: str, params: dict | None = None) -> None:
        payload = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        self._post(payload)

    # ---- protocol ----
    def initialize(self) -> dict:
        res = self._rpc("initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                       "clientInfo": {"name": "mascote", "version": "0.1"}})
        self._notify("notifications/initialized")
        self._initialized = True
        return res

    def _ensure_init(self) -> None:
        if not self._initialized:
            self.initialize()

    def fetch_tools(self) -> list[dict]:
        self._ensure_init()
        tools, cursor = [], None
        for _ in range(MAX_PAGES):
            res = self._rpc("tools/list", {"cursor": cursor} if cursor else {})
            for t in res.get("tools") or []:
                if isinstance(t, dict) and t.get("name"):
                    tools.append({"name": str(t["name"]),
                                  "description": str(t.get("description") or "")[:2000],
                                  "input_schema": t.get("inputSchema") or {"type": "object",
                                                                           "properties": {}}})
            cursor = res.get("nextCursor")
            if not cursor:
                break
        return tools

    @staticmethod
    def merge_catalog(old: list[dict] | None, new: list[dict]) -> list[dict]:
        """Keeps admin-set `enabled`/`level` for tools that still exist; new tools are disabled, level 3.
        Tools no longer offered by the server are dropped."""
        prev = {t.get("name"): t for t in (old or []) if isinstance(t, dict)}
        out = []
        for t in new:
            p = prev.get(t["name"])
            lvl = p.get("level") if p else None
            out.append({"name": t["name"], "description": t.get("description", ""),
                        "input_schema": t.get("input_schema") or {"type": "object", "properties": {}},
                        "level": lvl if isinstance(lvl, int) and 1 <= lvl <= 4 else 3,
                        "enabled": bool(p.get("enabled")) if p else False})
        return out

    # ---- connector ----
    def _catalog(self) -> list[dict]:
        tools = self.config.get("tools")
        return [t for t in tools if isinstance(t, dict) and t.get("name")] if isinstance(tools, list) else []

    def list_capabilities(self) -> dict[str, Capability]:
        out = {}
        for t in self._catalog():
            if t.get("enabled") is not True:
                continue
            lvl = t.get("level")
            out[t["name"]] = Capability(t["name"], lvl if isinstance(lvl, int) and 1 <= lvl <= 4 else 3,
                                        t.get("description", ""),
                                        t.get("input_schema") or {"type": "object", "properties": {}})
        return out

    def call(self, capability: str, params: dict) -> ConnectorResult:
        # MCP tool names are server-defined: never dispatch to cap_* methods.
        if capability not in self.list_capabilities():
            raise ConnectorError(f"mcp: ferramenta '{capability}' não habilitada")
        return self.invoke(capability, params)

    def invoke(self, capability: str, params: dict) -> ConnectorResult:
        if capability not in self.list_capabilities():
            raise ConnectorError(f"mcp: ferramenta '{capability}' não habilitada")
        self._ensure_init()
        res = self._rpc("tools/call", {"name": capability, "arguments": params or {}})
        text = "\n".join(c.get("text", "") for c in res.get("content") or []
                         if isinstance(c, dict) and c.get("type") == "text")[:MAX_TEXT]
        if res.get("isError"):
            detail = text[:200] or "sem detalhes"
            raise ConnectorError(f"mcp: ferramenta {capability} retornou erro: {detail}")
        data: dict = {"text": text}
        if res.get("structuredContent") is not None:
            data["structured"] = res["structuredContent"]
        return ConnectorResult(data, source=f"MCP {self.name} · {capability}")

    def health(self) -> Health:
        if not self.config.get("url"):
            return Health("unconfigured", "URL ausente")
        try:
            self._initialized = False
            self._session_id = None
            self.initialize()
            return Health("healthy")
        except Exception as e:  # noqa: BLE001
            return Health("down", str(e)[:200])
