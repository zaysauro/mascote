"""Request metrics (Prometheus text format) and structured access logs. In-process counters: each API
replica exposes its own; the scraper aggregates. No tenant data, query strings or bodies are recorded."""
from __future__ import annotations

import json
import logging
import time
from collections import defaultdict
from threading import Lock

BUCKETS = (0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)
_lock = Lock()
_requests: dict[tuple[str, str, str], int] = defaultdict(int)
_hist: dict[tuple[str, str], list[float]] = {}
_started = time.time()

access_log = logging.getLogger("mascote.access")


def route_label(request) -> str:
    r = request.scope.get("route")
    return getattr(r, "path", None) or "unmatched"


_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}


def observe(method: str, route: str, status: int, seconds: float) -> None:
    method = method if method in _METHODS else "OTHER"  # bounded label set
    with _lock:
        _requests[(method, route, str(status))] += 1
        h = _hist.setdefault((method, route), [0.0] * (len(BUCKETS) + 2))  # buckets..., count, sum
        for i, b in enumerate(BUCKETS):
            if seconds <= b:
                h[i] += 1
        h[-2] += 1
        h[-1] += seconds


def log_request(request_id: str, method: str, route: str, status: int, seconds: float, ip: str) -> None:
    access_log.info(json.dumps({"ts": round(time.time(), 3), "request_id": request_id, "method": method,
                                "route": route, "status": status, "duration_ms": round(seconds * 1000, 1),
                                "ip": ip}, ensure_ascii=False))


def _esc(v: str) -> str:
    return v.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


def render(extra: dict[str, float]) -> str:
    out = ["# HELP mascote_http_requests_total HTTP requests by route and status.",
           "# TYPE mascote_http_requests_total counter"]
    with _lock:
        for (m, r, s), n in sorted(_requests.items()):
            out.append(f'mascote_http_requests_total{{method="{m}",route="{_esc(r)}",status="{s}"}} {n}')
        out += ["# HELP mascote_http_request_duration_seconds Request latency.",
                "# TYPE mascote_http_request_duration_seconds histogram"]
        for (m, r), h in sorted(_hist.items()):
            lbl = f'method="{m}",route="{_esc(r)}"'
            for i, b in enumerate(BUCKETS):
                out.append(f'mascote_http_request_duration_seconds_bucket{{{lbl},le="{b}"}} {int(h[i])}')
            out.append(f'mascote_http_request_duration_seconds_bucket{{{lbl},le="+Inf"}} {int(h[-2])}')
            out.append(f"mascote_http_request_duration_seconds_count{{{lbl}}} {int(h[-2])}")
            out.append(f"mascote_http_request_duration_seconds_sum{{{lbl}}} {h[-1]:.6f}")
    out.append(f"mascote_process_uptime_seconds {time.time() - _started:.0f}")
    for k, v in extra.items():
        out.append(f"{k} {v}")
    return "\n".join(out) + "\n"
