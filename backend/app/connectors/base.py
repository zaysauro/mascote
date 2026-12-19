"""Integration Gateway: connector contract. Each connector instance is bound to ONE tenant's
integration row (its own config + decrypted secret), so credentials never cross tenants.

A connector exposes *capabilities*. Each capability has an autonomy level (1 read, 2 internal,
3 impact, 4 critical), a description and a JSON input schema; agents see them as tools. Static
connectors declare `capabilities` + `cap_<name>` methods; dynamic ones (REST, SQL, MCP) override
`list_capabilities()` and `invoke()`.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, ClassVar

import httpx


@dataclass
class ConnectorResult:
    data: Any
    source: str                 # human-readable provenance, e.g. "Monday board 123"
    fetched_at: str = field(default_factory=lambda: datetime.now(UTC).isoformat(timespec="seconds"))
    period: str | None = None
    is_fictitious: bool = False


@dataclass
class Health:
    status: str                 # healthy | degraded | down | unconfigured
    error: str | None = None


@dataclass
class Capability:
    name: str
    level: int
    description: str = ""
    input_schema: dict = field(default_factory=lambda: {"type": "object", "properties": {}})


@dataclass
class ConfigField:
    """Declarative config field, used for validation and to render the admin form."""
    name: str
    label: str
    type: str = "string"        # string | url | boolean | integer | json | string_list
    required: bool = False
    help: str = ""


class ConnectorError(Exception):
    pass


class Connector:
    kind: ClassVar[str] = "base"
    label: ClassVar[str] = "Base"
    # Static capabilities: name -> (level, description, input_schema)
    capabilities: ClassVar[dict[str, int]] = {}
    capability_docs: ClassVar[dict[str, tuple[str, dict]]] = {}
    config_fields: ClassVar[list[ConfigField]] = []
    secret_required: ClassVar[bool] = False
    secret_label: ClassVar[str] = "Credencial"

    def __init__(self, name: str, config: dict, secret: str | None,
                 transport: httpx.BaseTransport | None = None):
        self.name = name
        self.config = config or {}
        self.secret = secret
        self._transport = transport  # injectable for tests (httpx.MockTransport)

    # ---- capabilities ----
    def list_capabilities(self) -> dict[str, Capability]:
        out = {}
        for name, level in self.capabilities.items():
            desc, schema = self.capability_docs.get(name, ("", {"type": "object", "properties": {}}))
            out[name] = Capability(name, level, desc, schema)
        return out

    def call(self, capability: str, params: dict) -> ConnectorResult:
        if capability not in self.list_capabilities():
            raise ConnectorError(f"{self.kind} does not support '{capability}'")
        method = getattr(self, f"cap_{capability}", None)
        if method is not None:
            return method(**params)
        return self.invoke(capability, params)

    def invoke(self, capability: str, params: dict) -> ConnectorResult:
        raise ConnectorError(f"{self.kind}: capability '{capability}' not implemented")

    def health(self) -> Health:
        raise NotImplementedError

    # ---- config ----
    @classmethod
    def validate_config(cls, config: dict) -> dict:
        """Returns the config with known fields type-checked; raises ValueError with a readable message."""
        if not isinstance(config, dict):
            raise ValueError("config deve ser um objeto")
        for f in cls.config_fields:
            v = config.get(f.name)
            if v is None or v == "":
                if f.required:
                    raise ValueError(f"campo obrigatório: {f.label}")
                continue
            ok = {
                "string": isinstance(v, str), "url": isinstance(v, str) and v.startswith(("https://", "http://")),
                "boolean": isinstance(v, bool), "integer": isinstance(v, int) and not isinstance(v, bool),
                "json": isinstance(v, (dict, list)),
                "string_list": isinstance(v, list) and all(isinstance(x, str) for x in v),
            }.get(f.type, True)
            if not ok:
                raise ValueError(f"campo inválido: {f.label} ({f.type})")
        return config

    @classmethod
    def describe(cls) -> dict:
        return {"kind": cls.kind, "label": cls.label, "secret_required": cls.secret_required,
                "secret_label": cls.secret_label,
                "config_fields": [f.__dict__ for f in cls.config_fields]}

    def http(self, timeout: float = 30) -> httpx.Client:
        from .net import GuardedTransport  # pinned-IP connection + response size/time caps
        return httpx.Client(transport=GuardedTransport(self._transport), timeout=timeout, follow_redirects=False)
