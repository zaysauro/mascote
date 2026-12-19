"""Create (or reset the password of) a platform operator. Run by whoever installs Mascote:

    uv run python -m scripts.create_operator ops@sua-empresa.com "Nome do operador" [--totp]

The password is read interactively (or from MASCOTE_OPERATOR_PASSWORD for automation) — never hard-coded.
--totp (re)generates the operator's authenticator secret and prints the otpauth:// URI ONCE (required for
operators outside development). Needs MASCOTE_CREDENTIALS_KEY, as the API does."""
import getpass
import os
import sys

import psycopg

from app.core.security import hash_password


def main(email: str, name: str, admin_url: str, totp: bool = False) -> None:
    pw = os.getenv("MASCOTE_OPERATOR_PASSWORD") or getpass.getpass("Senha (mín. 12 caracteres): ")
    if len(pw) < 12:
        sys.exit("senha muito curta")
    with psycopg.connect(admin_url) as conn:
        conn.execute("INSERT INTO platform_operators (email, name, password_hash) VALUES (%s,%s,%s) "
                     "ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, name=EXCLUDED.name, "
                     "failed_logins=0, locked_until=NULL", (email.lower(), name, hash_password(pw)))
        if totp:
            from urllib.parse import quote

            from app.core.security import encrypt_secret, totp_new_secret
            secret = totp_new_secret()
            conn.execute("UPDATE platform_operators SET totp_secret_enc=%s, last_totp_step=NULL WHERE email=%s",
                         (encrypt_secret(secret).hex(), email.lower()))
            print("Adicione ao aplicativo autenticador (exibido só agora):")
            print(f"otpauth://totp/Mascote:{quote(email.lower())}?secret={secret}&issuer=Mascote")
    print(f"operador {email.lower()} pronto")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], os.getenv("MASCOTE_ADMIN_DATABASE_URL", "postgresql:///mascote"),
         totp="--totp" in sys.argv[3:])
