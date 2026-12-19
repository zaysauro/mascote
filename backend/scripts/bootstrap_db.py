"""Create the MUSE database(s) and the least-privilege runtime role, then run migrations.

Usage: uv run python -m scripts.bootstrap_db [--db muse] [--app-password ...]
Requires an admin connection (MUSE_ADMIN_SERVER_URL, default: local socket, db `postgres`).
"""
import argparse
import os

import psycopg
from psycopg import sql

from scripts.migrate import migrate


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.getenv("MUSE_DB_NAME", "muse"))
    ap.add_argument("--app-password", default=os.getenv("MUSE_APP_DB_PASSWORD", "muse_app_dev"))
    ap.add_argument("--platform-password", default=os.getenv("MUSE_PLATFORM_DB_PASSWORD", "muse_platform_dev"))
    args = ap.parse_args()
    server = os.getenv("MUSE_ADMIN_SERVER_URL", "postgresql:///postgres")

    with psycopg.connect(server, autocommit=True) as conn:
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname='muse_app'").fetchone()
        stmt = "ALTER ROLE muse_app" if exists else "CREATE ROLE muse_app"
        conn.execute(sql.SQL(stmt + " LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD {}")
                     .format(sql.Literal(args.app_password)))
        # Platform console role: only EXECUTE on the platform functions (migration 014), no table access.
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname='muse_platform'").fetchone()
        stmt = "ALTER ROLE muse_platform" if exists else "CREATE ROLE muse_platform"
        conn.execute(sql.SQL(stmt + " LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD {}")
                     .format(sql.Literal(args.platform_password)))
        if not conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (args.db,)).fetchone():
            conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(args.db)))
            print(f"created database {args.db}")

    base = server.rsplit("/", 1)[0]
    migrate(f"{base}/{args.db}")


if __name__ == "__main__":
    main()
