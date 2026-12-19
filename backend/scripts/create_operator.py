"""Create (or reset the password of) a platform operator. Run by whoever installs MUSE:

    uv run python -m scripts.create_operator ops@sua-empresa.com "Nome do operador"

The password is read interactively (or from MUSE_OPERATOR_PASSWORD for automation) — never hard-coded."""
import getpass
import os
import sys

import psycopg

from app.core.security import hash_password


def main(email: str, name: str, admin_url: str) -> None:
    pw = os.getenv("MUSE_OPERATOR_PASSWORD") or getpass.getpass("Senha (mín. 12 caracteres): ")
    if len(pw) < 12:
        sys.exit("senha muito curta")
    with psycopg.connect(admin_url) as conn:
        conn.execute("INSERT INTO platform_operators (email, name, password_hash) VALUES (%s,%s,%s) "
                     "ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, name=EXCLUDED.name, "
                     "failed_logins=0, locked_until=NULL", (email.lower(), name, hash_password(pw)))
    print(f"operador {email.lower()} pronto")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], os.getenv("MUSE_ADMIN_DATABASE_URL", "postgresql:///muse"))
