"""Database access. Every tenant-scoped operation runs inside `tenant_tx`, which sets
`app.tenant_id` for the transaction so Postgres RLS enforces isolation."""
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import get_settings

_pool: ConnectionPool | None = None


def pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        _pool = ConnectionPool(get_settings().database_url, min_size=1, max_size=10,
                               kwargs={"row_factory": dict_row}, open=True)
    return _pool


def close_pool() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


@contextmanager
def tenant_tx(tenant_id: UUID | str | None) -> Iterator[Connection]:
    """One transaction bound to one tenant. tenant_id=None => no tenant (RLS denies all rows)."""
    with pool().connection() as conn, conn.transaction():
        conn.execute("SELECT set_config('app.tenant_id', %s, true)",
                     (str(tenant_id) if tenant_id else "",))
        yield conn
