"""Database access. Every tenant-scoped operation runs inside `tenant_tx`, which sets
`app.tenant_id` for the transaction so Postgres RLS enforces isolation."""
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import get_settings

def _kwargs(**extra) -> dict:
    kw = {"row_factory": dict_row, **extra}
    if not get_settings().db_prepared_statements:
        kw["prepare_threshold"] = None
    return kw


def _check():
    """Serverless instances are frozen between requests, so a pooled connection may be dead on wake-up."""
    return ConnectionPool.check_connection if get_settings().serverless else None


_pool: ConnectionPool | None = None
_platform_pool: ConnectionPool | None = None


def pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        _pool = ConnectionPool(get_settings().database_url, min_size=0 if get_settings().serverless else 1,
                               max_size=get_settings().db_pool_max, check=_check(), kwargs=_kwargs(), open=True)
    return _pool


def platform_pool() -> ConnectionPool:
    global _platform_pool
    if _platform_pool is None:
        _platform_pool = ConnectionPool(get_settings().platform_database_url, min_size=0, max_size=4,
                                        check=_check(), kwargs=_kwargs(), open=True)
    return _platform_pool


_limiter_pool: ConnectionPool | None = None


def limiter_pool() -> ConnectionPool:
    """Separate tiny pool for the rate limiter, so a check made while a request already holds a
    connection from the main pool can never wait on that same pool."""
    global _limiter_pool
    if _limiter_pool is None:
        _limiter_pool = ConnectionPool(get_settings().database_url, min_size=0, max_size=4, timeout=3,
                                       check=_check(), kwargs=_kwargs(autocommit=True), open=True)
    return _limiter_pool


def close_pool() -> None:
    global _pool, _platform_pool, _limiter_pool
    for p in (_pool, _platform_pool, _limiter_pool):
        if p is not None:
            p.close()
    _pool = _platform_pool = _limiter_pool = None


@contextmanager
def platform_tx() -> Iterator[Connection]:
    """Platform console transaction (role mascote_platform: only the platform SECURITY DEFINER functions)."""
    with platform_pool().connection() as conn, conn.transaction():
        yield conn


@contextmanager
def tenant_tx(tenant_id: UUID | str | None) -> Iterator[Connection]:
    """One transaction bound to one tenant. tenant_id=None => no tenant (RLS denies all rows)."""
    with pool().connection() as conn, conn.transaction():
        conn.execute("SELECT set_config('app.tenant_id', %s, true)",
                     (str(tenant_id) if tenant_id else "",))
        yield conn
