"""Generic REST/CRM connector. The admin declares named endpoints in config; each becomes a
capability with its own input schema and autonomy level. Non-GET endpoints are always level >= 3.
Requests can never leave the configured base_url host."""
from __future__ import annotations

from urllib.parse import quote, urljoin, urlparse

import httpx

from .base import Capability, ConfigField, Connector, ConnectorError, ConnectorResult, Health
from .net import check_url

METHODS = {"GET", "POST", "PATCH", "PUT"}
TYPES = {"string": str, "integer": int, "number": (int, float), "boolean": bool}
LOCATIONS = {"query", "path", "body"}
MAX_TEXT = 20_000
TIMEOUT = 20


def _type_ok(t: str, v) -> bool:
    if t != "boolean" and isinstance(v, bool):
        return False
    return isinstance(v, TYPES[t])


class RestApiConnector(Connector):
    kind = "rest_api"
    label = "API REST / CRM genérico"
    config_fields = [
        ConfigField("base_url", "URL base da API", "url", required=True),
        ConfigField("auth_header", "Header de autenticação", "string", help="Padrão: Authorization"),
        ConfigField("auth_scheme", "Esquema de autenticação", "string", help="Ex.: Bearer"),
        ConfigField("health_path", "Caminho de health check", "string", help="Vazio = URL base"),
        ConfigField("endpoints", "Endpoints (JSON)", "json", required=True,
                    help='{"nome": {"method","path","description","level","params"}}'),
    ]
    secret_required = False
    secret_label = "Token da API"

    # ---- config ----
    @classmethod
    def validate_config(cls, config: dict) -> dict:
        config = super().validate_config(config)
        eps = config.get("endpoints")
        if not isinstance(eps, dict) or not eps:
            raise ValueError("endpoints deve ser um objeto com ao menos um endpoint")
        for name, ep in eps.items():
            if not isinstance(name, str) or not name.replace("_", "").isalnum():
                raise ValueError(f"nome de endpoint inválido: {name}")
            if not isinstance(ep, dict):
                raise ValueError(f"endpoint {name}: deve ser um objeto")
            if str(ep.get("method", "GET")).upper() not in METHODS:
                raise ValueError(f"endpoint {name}: método inválido")
            path = ep.get("path")
            if not isinstance(path, str) or not path.startswith("/") or path.startswith("//"):
                raise ValueError(f"endpoint {name}: path deve começar com '/'")
            lvl = ep.get("level", 1)
            if not isinstance(lvl, int) or isinstance(lvl, bool) or not 1 <= lvl <= 4:
                raise ValueError(f"endpoint {name}: level deve ser 1..4")
            params = ep.get("params", {})
            if not isinstance(params, dict):
                raise ValueError(f"endpoint {name}: params deve ser um objeto")
            for p, spec in params.items():
                if not isinstance(spec, dict) or spec.get("type", "string") not in TYPES \
                        or spec.get("in", "query") not in LOCATIONS:
                    raise ValueError(f"endpoint {name}: parâmetro inválido {p}")
                if spec.get("in") == "path" and "{" + p + "}" not in path:
                    raise ValueError(f"endpoint {name}: parâmetro de path {p} ausente no path")
        return config

    # ---- capabilities ----
    def _endpoints(self) -> dict:
        eps = self.config.get("endpoints")
        return eps if isinstance(eps, dict) else {}

    @staticmethod
    def _level(ep: dict) -> int:
        lvl = ep.get("level", 1)
        lvl = lvl if isinstance(lvl, int) and 1 <= lvl <= 4 else 3
        if str(ep.get("method", "GET")).upper() != "GET":
            lvl = max(lvl, 3)
        return lvl

    def list_capabilities(self) -> dict[str, Capability]:
        out = {}
        for name, ep in self._endpoints().items():
            if not isinstance(ep, dict):
                continue
            props, req = {}, []
            for p, spec in (ep.get("params") or {}).items():
                props[p] = {"type": spec.get("type", "string"), "description": spec.get("description", "")}
                if spec.get("required"):
                    req.append(p)
            schema = {"type": "object", "properties": props, "additionalProperties": False}
            if req:
                schema["required"] = req
            out[name] = Capability(name, self._level(ep), ep.get("description", ""), schema)
        return out

    def _base(self) -> str:
        base = self.config.get("base_url")
        if not isinstance(base, str) or not base:
            raise ConnectorError("rest_api: base_url não configurada")
        return base if base.endswith("/") else base + "/"

    def _build_url(self, path: str) -> str:
        base = self._base()
        url = urljoin(base, path.lstrip("/"))
        b, u = urlparse(base), urlparse(url)
        if (u.scheme, u.netloc) != (b.scheme, b.netloc):
            raise ConnectorError("rest_api: destino fora do host configurado")
        return url

    def _headers(self) -> dict:
        h = {"Accept": "application/json"}
        if self.secret:
            scheme = self.config.get("auth_scheme")
            h[self.config.get("auth_header") or "Authorization"] = f"{scheme} {self.secret}" if scheme \
                else self.secret
        return h

    def invoke(self, capability: str, params: dict) -> ConnectorResult:
        ep = self._endpoints().get(capability)
        if not isinstance(ep, dict):
            raise ConnectorError(f"rest_api: endpoint desconhecido '{capability}'")
        decl = ep.get("params") or {}
        params = params or {}
        unknown = set(params) - set(decl)
        if unknown:
            raise ConnectorError(f"rest_api: parâmetros não permitidos: {', '.join(sorted(unknown))}")
        query, body, path = {}, {}, ep["path"]
        for p, spec in decl.items():
            if p not in params or params[p] is None:
                if spec.get("required"):
                    raise ConnectorError(f"rest_api: parâmetro obrigatório ausente: {p}")
                continue
            v = params[p]
            if not _type_ok(spec.get("type", "string"), v):
                raise ConnectorError(f"rest_api: tipo inválido para {p}")
            where = spec.get("in", "query")
            if where == "path":
                if str(v).strip() in (".", "..") or not str(v).strip():
                    raise ConnectorError(f"rest_api: valor inválido para {p}")
                path = path.replace("{" + p + "}", quote(str(v), safe=""))
            elif where == "body":
                body[p] = v
            else:
                query[p] = v
        if "{" in path:
            raise ConnectorError("rest_api: parâmetros de path não preenchidos")
        url = check_url(self._build_url(path))
        method = str(ep.get("method", "GET")).upper()
        try:
            with self.http(TIMEOUT) as c:
                r = c.request(method, url, params=query or None,
                              json=body if (body and method != "GET") else None, headers=self._headers())
        except httpx.HTTPError as e:
            raise ConnectorError("rest_api: falha de comunicação") from e
        if r.status_code >= 400:
            raise ConnectorError(f"rest_api: erro {r.status_code} em {capability}")
        try:
            data = r.json()
        except ValueError:
            data = r.text[:MAX_TEXT]
        return ConnectorResult(data, source=f"{self.name} {method} {urlparse(url).path}")

    def health(self) -> Health:
        try:
            hp = self.config.get("health_path")
            url = check_url(self._build_url(hp) if hp else self._base())
            with self.http(10) as c:
                r = c.get(url, headers=self._headers())
            if r.status_code < 400:
                return Health("healthy")
            if r.status_code in (401, 403):
                return Health("degraded", f"autenticação recusada ({r.status_code})")
            return Health("degraded" if r.status_code < 500 else "down", f"HTTP {r.status_code}")
        except Exception as e:  # noqa: BLE001
            return Health("down", str(e)[:200])
