"""Create the Mascote database(s) and the least-privilege runtime role, then run migrations.

Usage: uv run python -m scripts.bootstrap_db [--db mascote] [--app-password ...]
Requires an admin connection (MASCOTE_ADMIN_SERVER_URL, default: local socket, db `postgres`).
"""
import argparse
import os

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

from scripts.migrate import migrate


def ensure_role(conn: psycopg.Connection, name: str, password: str) -> None:
    """Creates the role, or resets its password. Works for a managed-database owner that is not superuser
    (only a superuser may even mention SUPERUSER in ALTER ROLE), so privileges are verified, not assumed."""
    role, pw = sql.Identifier(name), sql.Literal(password)
    if conn.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (name,)).fetchone():
        conn.execute(sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(role, pw))
    else:
        conn.execute(sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD {}")
                     .format(role, pw))
    elevated = conn.execute("SELECT rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole FROM pg_roles "
                            "WHERE rolname=%s", (name,)).fetchone()[0]
    if elevated:
        raise SystemExit(f"role {name} has elevated privileges (RLS would not hold); fix it before continuing")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.getenv("MASCOTE_DB_NAME", "mascote"))
    ap.add_argument("--app-password", default=os.getenv("MASCOTE_APP_DB_PASSWORD", "mascote_app_dev"))
    ap.add_argument("--platform-password", default=os.getenv("MASCOTE_PLATFORM_DB_PASSWORD", "mascote_platform_dev"))
    args = ap.parse_args()
    server = os.getenv("MASCOTE_ADMIN_SERVER_URL", "postgresql:///postgres")

    with psycopg.connect(server, autocommit=True) as conn:
        ensure_role(conn, "mascote_app", args.app_password)
        # Platform console role: only EXECUTE on the platform functions (migration 014), no table access.
        ensure_role(conn, "mascote_platform", args.platform_password)
        if not conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (args.db,)).fetchone():
            conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(args.db)))
            print(f"created database {args.db}")

    migrate(make_conninfo(server, dbname=args.db))  # keeps sslmode and other connection options


if __name__ == "__main__":
    main()
