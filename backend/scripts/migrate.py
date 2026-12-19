"""Minimal, deterministic SQL migration runner (migrations/NNN_*.sql, applied in order once)."""
import os
import sys
from pathlib import Path

import psycopg

MIGRATIONS = Path(__file__).resolve().parent.parent / "migrations"


def migrate(admin_url: str) -> list[str]:
    applied_now = []
    with psycopg.connect(admin_url) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations "
                     "(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
        done = {r[0] for r in conn.execute("SELECT name FROM schema_migrations")}
        for f in sorted(MIGRATIONS.glob("*.sql")):
            if f.name in done:
                continue
            with conn.transaction():
                conn.execute(f.read_text())
                conn.execute("INSERT INTO schema_migrations (name) VALUES (%s)", (f.name,))
            applied_now.append(f.name)
            print(f"applied {f.name}")
    return applied_now


if __name__ == "__main__":
    migrate(sys.argv[1] if len(sys.argv) > 1 else os.getenv("MASCOTE_ADMIN_DATABASE_URL", "postgresql:///mascote"))
