"""Client address used for rate limits and logs."""
import ipaddress

from fastapi import Request

from .config import get_settings


def client_ip(request: Request) -> str:
    """Peer address, or the header named by MASCOTE_CLIENT_IP_HEADER. Set that header ONLY when the
    platform in front of the API overwrites it on every request (e.g. Vercel's `x-real-ip`); otherwise a
    caller could choose its own address and escape the limits."""
    header = get_settings().client_ip_header
    if header:
        try:
            return str(ipaddress.ip_address(request.headers.get(header, "").strip()))
        except ValueError:
            pass
    return request.client.host if request.client else "?"
