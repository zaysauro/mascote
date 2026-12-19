"""Create the Mascote database(s) and the least-privilege runtime role, then run migrations.

Usage: uv run python -m scripts.bootstrap_db [--db mascote] [--app-password ...]
Requires an admin connection (MASCOTE_ADMIN_SERVER_URL, default: local socket, db `postgres`).
"""
import argparse
import os

import psycopg
from psycopg import sql

from scripts.migrate import migrate


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.getenv("MASCOTE_DB_NAME", "mascote"))
    ap.add_argument("--app-password", default=os.getenv("MASCOTE_APP_DB_PASSWORD", "mascote_app_dev"))
    ap.add_argument("--platform-password", default=os.getenv("MASCOTE_PLATFORM_DB_PASSWORD", "mascote_platform_dev"))
    args = ap.parse_args()
    server = os.getenv("MASCOTE_ADMIN_SERVER_URL", "postgresql:///postgres")

    with psycopg.connect(server, autocommit=True) as conn:
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname='mascote_app'").fetchone()
        stmt = "ALTER ROLE mascote_app" if exists else "CREATE ROLE mascote_app"
        conn.execute(sql.SQL(stmt + " LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD {}")
                     .format(sql.Literal(args.app_password)))
        # Platform console role: only EXECUTE on the platform functions (migration 014), no table access.
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname='mascote_platform'").fetchone()
        stmt = "ALTER ROLE mascote_platform" if exists else "CREATE ROLE mascote_platform"
        conn.execute(sql.SQL(stmt + " LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD {}")
                     .format(sql.Literal(args.platform_password)))
        if not conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (args.db,)).fetchone():
            conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(args.db)))
            print(f"created database {args.db}")

    base = server.rsplit("/", 1)[0]
    migrate(f"{base}/{args.db}")


if __name__ == "__main__":
    main()
