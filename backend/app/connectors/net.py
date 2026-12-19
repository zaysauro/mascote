"""Outbound network policy for connectors (SSRF guard). Tenant admins configure URLs, so a URL must
not reach the Mascote host's private network unless the operator explicitly allows it.

DNS rebinding: a name is resolved once, every address is checked, and the connection is then made to
the checked address (HTTP: `GuardedTransport`; PostgreSQL: `hostaddr`), so a second lookup cannot swap
in a private IP. Responses are capped in bytes and total time."""
import ipaddress
import socket
import time
from collections.abc import Iterator

import httpx

from app.core.config import get_settings

from .base import ConnectorError

MAX_RESPONSE_BYTES = 10 * 1024 * 1024
MAX_RESPONSE_SECONDS = 60.0
_CGNAT = ipaddress.ip_network("100.64.0.0/10")  # shared address space (incl. some cloud metadata)
_SITE_LOCAL6 = ipaddress.ip_network("fec0::/10")  # deprecated IPv6 site-local


def check_url(url: str) -> str:
    s = get_settings()
    u = httpx.URL(url) if isinstance(url, str) else url
    if u.scheme not in ("https", "http") or not u.host:
        raise ConnectorError("URL inválida")
    if u.scheme == "http" and not s.allow_private_connectors:
        raise ConnectorError("somente https é permitido")
    if u.userinfo:
        raise ConnectorError("credenciais na URL não são permitidas")
    if s.allow_private_connectors:
        return str(url)
    resolve_public(u.host, u.port or (443 if u.scheme == "https" else 80))
    return str(url)


def _blocked(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast
            or ip.is_unspecified or (ip.version == 4 and ip in _CGNAT) or (ip.version == 6 and ip in _SITE_LOCAL6))


def resolve_public(host: str, port: int) -> list[str]:
    """Resolves `host` and returns its addresses; refuses if ANY of them is non-public."""
    if not host or host.startswith("/"):
        raise ConnectorError("destino inválido")
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as e:
        raise ConnectorError(f"host não resolvido: {host}") from e
    ips: list[str] = []
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if _blocked(ip):
            raise ConnectorError("destino em rede privada não permitido")
        if str(ip) not in ips:
            ips.append(str(ip))
    if not ips:
        raise ConnectorError(f"host não resolvido: {host}")
    return ips


def check_host(host: str, port: int) -> list[str] | None:
    """Kept for callers that only need the check. None when private connectors are allowed."""
    if get_settings().allow_private_connectors:
        return None
    return resolve_public(host, port)


class _CappedStream(httpx.SyncByteStream):
    def __init__(self, inner: httpx.SyncByteStream, max_bytes: int, deadline: float):
        self._inner, self._max, self._deadline = inner, max_bytes, deadline

    def __iter__(self) -> Iterator[bytes]:
        n = 0
        for chunk in self._inner:
            n += len(chunk)
            if n > self._max:
                raise ConnectorError(f"resposta excede o limite de {self._max // (1024 * 1024)} MB")
            if time.monotonic() > self._deadline:
                raise ConnectorError("tempo total da resposta excedido")
            yield chunk

    def close(self) -> None:
        self._inner.close()


class GuardedTransport(httpx.BaseTransport):
    """Connects to the address that passed the SSRF check (TLS still verifies the original name via SNI)
    and caps the response size/time. An injected transport (tests) skips pinning but keeps the caps."""

    def __init__(self, inner: httpx.BaseTransport | None = None, max_bytes: int = MAX_RESPONSE_BYTES,
                 max_seconds: float = MAX_RESPONSE_SECONDS):
        self._pin = inner is None
        self._inner = inner or httpx.HTTPTransport(retries=0)
        self._max_bytes, self._max_seconds = max_bytes, max_seconds

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        deadline = time.monotonic() + self._max_seconds
        if self._pin and not get_settings().allow_private_connectors:
            url = request.url
            if url.scheme not in ("https", "http") or (url.scheme == "http"):
                raise ConnectorError("somente https é permitido")
            host = url.host
            ip = resolve_public(host, url.port or 443)[0]
            request.extensions = {**request.extensions, "sni_hostname": host}
            request.url = url.copy_with(host=ip)  # the Host header keeps the original name
        # Compressed bodies would be inflated by httpx AFTER the byte cap (a 50 KB gzip bomb -> GBs):
        # ask for identity and refuse anything else.
        request.headers["Accept-Encoding"] = "identity"
        resp = self._inner.handle_request(request)
        enc = resp.headers.get("content-encoding", "identity").strip().lower()
        if enc not in ("", "identity"):
            resp.close()
            raise ConnectorError("resposta comprimida não permitida (content-encoding)")
        resp.stream = _CappedStream(resp.stream, self._max_bytes, deadline)  # type: ignore[arg-type]
        return resp

    def close(self) -> None:
        self._inner.close()
