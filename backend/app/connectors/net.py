"""Outbound URL policy for connectors (SSRF guard). Tenant admins configure URLs, so a URL must
not reach the MUSE host's private network unless the operator explicitly allows it."""
import ipaddress
import socket
from urllib.parse import urlparse

from app.core.config import get_settings

from .base import ConnectorError


def check_url(url: str) -> str:
    s = get_settings()
    u = urlparse(url)
    if u.scheme not in ("https", "http") or not u.hostname:
        raise ConnectorError("URL inválida")
    if u.scheme == "http" and not s.allow_private_connectors:
        raise ConnectorError("somente https é permitido")
    if u.username or u.password:
        raise ConnectorError("credenciais na URL não são permitidas")
    if s.allow_private_connectors:
        return url
    check_host(u.hostname, u.port or (443 if u.scheme == "https" else 80))
    return url


_CGNAT = ipaddress.ip_network("100.64.0.0/10")  # shared address space (incl. some cloud metadata)


def check_host(host: str, port: int) -> None:
    """Refuses hosts that resolve to non-public addresses. No-op when private connectors are allowed."""
    if get_settings().allow_private_connectors:
        return
    if not host or host.startswith("/"):
        raise ConnectorError("destino inválido")
    try:
        infos = socket.getaddrinfo(host, port)
    except socket.gaierror as e:
        raise ConnectorError(f"host não resolvido: {host}") from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast \
                or ip.is_unspecified or (ip.version == 4 and ip in _CGNAT):
            raise ConnectorError("destino em rede privada não permitido")
