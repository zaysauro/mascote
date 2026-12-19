"""Rate limiting. Default: in-process sliding window (one API instance). With
MASCOTE_RATE_LIMIT_BACKEND=postgres the counters live in Postgres (`mascote_rate_hit`, fixed window), shared by
every API replica — no extra infrastructure. If the database is unreachable the call fails closed."""
import time
from collections import defaultdict, deque
from threading import Lock


class RateLimiter:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()
        self._calls = 0

    def allow(self, key: str, limit: int, window_s: float = 60.0) -> bool:
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > window_s:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
            self._calls += 1
            if self._calls % 1000 == 0:  # prune idle keys so random keys cannot grow memory forever
                for k in [k for k, v in self._hits.items() if not v or now - v[-1] > 3600]:
                    del self._hits[k]
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


class PostgresRateLimiter:
    def allow(self, key: str, limit: int, window_s: float = 60.0) -> bool:
        from .db import limiter_pool
        try:
            with limiter_pool().connection() as conn:
                return conn.execute("SELECT mascote_rate_hit(%s,%s,%s) AS ok",
                                    (key, limit, max(1, int(window_s)))).fetchone()["ok"]
        except Exception:  # noqa: BLE001 — fail closed: no database, no unlimited retries
            return False

    def reset(self) -> None:  # counters expire with their window
        pass


class _Limiter:
    """Picks the backend from settings at call time (tests and settings can switch it)."""
    _memory = RateLimiter()
    _pg = PostgresRateLimiter()

    def _backend(self):
        from .config import get_settings
        return self._pg if get_settings().rate_limit_backend == "postgres" else self._memory

    def allow(self, key: str, limit: int, window_s: float = 60.0) -> bool:
        return self._backend().allow(key, limit, window_s)

    def reset(self) -> None:
        self._memory.reset()


limiter = _Limiter()
