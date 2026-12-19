"""Minimal DNS TXT lookup over UDP (stdlib only) for custom-domain verification.

Asks the system resolver (first `nameserver` in /etc/resolv.conf, or MASCOTE_DNS_RESOLVER). Only TXT
records of the exact name are returned; answers are bounded in size and count."""
from __future__ import annotations

import os
import random
import socket
import struct


class DNSError(Exception):
    pass


def _resolver() -> str:
    env = os.getenv("MASCOTE_DNS_RESOLVER")
    if env:
        return env
    try:
        with open("/etc/resolv.conf") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2 and parts[0] == "nameserver":
                    return parts[1]
    except OSError:
        pass
    return "1.1.1.1"


def _encode_name(name: str) -> bytes:
    out = b""
    for label in name.rstrip(".").split("."):
        raw = label.encode("idna")
        if not 0 < len(raw) < 64:
            raise DNSError("nome inválido")
        out += bytes([len(raw)]) + raw
    return out + b"\x00"


def _skip_name(msg: bytes, i: int) -> int:
    while True:
        if i >= len(msg):
            raise DNSError("resposta truncada")
        n = msg[i]
        if n == 0:
            return i + 1
        if n & 0xC0 == 0xC0:
            return i + 2
        i += n + 1


def lookup_txt(name: str, timeout: float = 3.0) -> list[str]:
    qid = random.randint(0, 0xFFFF)
    query = struct.pack(">HHHHHH", qid, 0x0100, 1, 0, 0, 0) + _encode_name(name) + struct.pack(">HH", 16, 1)
    server = _resolver()
    family = socket.AF_INET6 if ":" in server else socket.AF_INET
    with socket.socket(family, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        try:
            s.sendto(query, (server, 53))
            msg, addr = s.recvfrom(4096)
        except OSError as e:
            raise DNSError(f"falha ao consultar DNS: {e}") from None
    if addr is not None and addr[0] != server:
        raise DNSError("resposta de origem inesperada")
    try:
        return _parse(msg, qid)
    except (struct.error, IndexError) as e:
        raise DNSError("resposta DNS malformada") from e


def _parse(msg: bytes, qid: int) -> list[str]:
    if len(msg) < 12:
        raise DNSError("resposta inválida")
    rid, flags, qd, an, _, _ = struct.unpack(">HHHHHH", msg[:12])
    if rid != qid:
        raise DNSError("resposta não corresponde à consulta")
    rcode = flags & 0x000F
    if rcode == 3:
        return []  # NXDOMAIN
    if rcode != 0:
        raise DNSError(f"erro DNS (rcode {rcode})")
    i = 12
    for _ in range(qd):
        i = _skip_name(msg, i) + 4
    out: list[str] = []
    for _ in range(min(an, 50)):
        i = _skip_name(msg, i)
        rtype, _cls, _ttl, rdlen = struct.unpack(">HHIH", msg[i:i + 10])
        i += 10
        if i + rdlen > len(msg):
            raise DNSError("resposta truncada")
        rdata = msg[i:i + rdlen]
        i += rdlen
        if rtype != 16:
            continue
        j, parts = 0, []
        while j < len(rdata):
            ln = rdata[j]
            if j + 1 + ln > len(rdata):
                raise DNSError("registro TXT malformado")
            parts.append(rdata[j + 1:j + 1 + ln].decode("utf-8", "replace"))
            j += 1 + ln
        out.append("".join(parts)[:500])
    return out
