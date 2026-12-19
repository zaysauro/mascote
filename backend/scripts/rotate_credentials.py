"""Re-encrypts every stored integration credential (and operator TOTP secret) with the FIRST key in
MASCOTE_CREDENTIALS_KEY. Rotation: prepend the new key (new,old), run this, then remove the old key.

    uv run python -m scripts.rotate_credentials

Runs with the admin role (MASCOTE_ADMIN_DATABASE_URL); prints only counts, never secrets."""
import os

import psycopg

from app.core.security import rotate_secret


def main(admin_url: str) -> None:
    n_int = n_op = 0
    with psycopg.connect(admin_url) as conn:
        for iid, enc in conn.execute("SELECT id, secret_enc FROM integrations WHERE secret_enc IS NOT NULL").fetchall():
            conn.execute("UPDATE integrations SET secret_enc=%s WHERE id=%s", (rotate_secret(enc), iid))
            n_int += 1
        for oid, enc in conn.execute("SELECT id, totp_secret_enc FROM platform_operators "
                                     "WHERE totp_secret_enc IS NOT NULL").fetchall():
            conn.execute("UPDATE platform_operators SET totp_secret_enc=%s WHERE id=%s",
                         (rotate_secret(bytes.fromhex(enc)).hex(), oid))
            n_op += 1
    print(f"recifrados: {n_int} credenciais de integração, {n_op} segredos TOTP de operadores")


if __name__ == "__main__":
    main(os.getenv("MASCOTE_ADMIN_DATABASE_URL", "postgresql:///mascote"))
