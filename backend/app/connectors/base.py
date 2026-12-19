"""Integration Gateway: connector contract. Each connector instance is bound to ONE tenant's
integration row (its own config + decrypted secret), so credentials never cross tenants."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any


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


class ConnectorError(Exception):
    pass


class Connector:
    kind: str = "base"
    # capability name -> autonomy level required (1 read, 2 internal, 3 impact, 4 critical)
    capabilities: dict[str, int] = {}

    def __init__(self, name: str, config: dict, secret: str | None):
        self.name = name
        self.config = config or {}
        self.secret = secret

    def health(self) -> Health:
        raise NotImplementedError

    def call(self, capability: str, params: dict) -> ConnectorResult:
        if capability not in self.capabilities:
            raise ConnectorError(f"{self.kind} does not support '{capability}'")
        return getattr(self, f"cap_{capability}")(**params)
