"""Password hashing, session tokens and credential encryption."""
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID

import bcrypt
import jwt
from cryptography.fernet import Fernet

from .config import get_settings

ALGO = "HS256"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode()[:72], hashed.encode())
    except ValueError:
        return False


# Constant-time dummy check so unknown e-mails take as long as wrong passwords.
_DUMMY_HASH = bcrypt.hashpw(b"muse-dummy", bcrypt.gensalt(rounds=12)).decode()


def burn_time() -> None:
    verify_password("x", _DUMMY_HASH)


def issue_token(session_id: UUID, tenant_id: UUID, user_id: UUID, expires_at: datetime) -> str:
    s = get_settings()
    payload = {"sid": str(session_id), "tid": str(tenant_id), "sub": str(user_id),
               "exp": int(expires_at.timestamp()), "iat": int(datetime.now(UTC).timestamp())}
    return jwt.encode(payload, s.jwt_secret, algorithm=ALGO)


def decode_token(token: str) -> dict:
    claims = jwt.decode(token, get_settings().jwt_secret, algorithms=[ALGO],
                        options={"require": ["sid", "tid", "sub", "exp"]})
    if claims.get("typ") == "platform":
        raise jwt.InvalidTokenError("platform token used on tenant API")
    return claims


def issue_platform_token(session_id: UUID, operator_id: UUID, expires_at: datetime) -> str:
    """Operator token: different claim set ("op", typ=platform) so it can never pass as a tenant token."""
    payload = {"sid": str(session_id), "op": str(operator_id), "typ": "platform",
               "exp": int(expires_at.timestamp()), "iat": int(datetime.now(UTC).timestamp())}
    return jwt.encode(payload, get_settings().jwt_secret, algorithm=ALGO)


def decode_platform_token(token: str) -> dict:
    claims = jwt.decode(token, get_settings().jwt_secret, algorithms=[ALGO],
                        options={"require": ["sid", "op", "typ", "exp"]})
    if claims.get("typ") != "platform" or "tid" in claims:
        raise jwt.InvalidTokenError("not a platform token")
    return claims


def new_secret_token() -> tuple[str, str]:
    """Random URL-safe token and its sha256 (only the hash is stored)."""
    import secrets
    tok = secrets.token_urlsafe(32)
    return tok, hashlib.sha256(tok.encode()).hexdigest()


def token_hash(tok: str) -> str:
    return hashlib.sha256(tok.encode()).hexdigest()


def session_expiry() -> datetime:
    return datetime.now(UTC) + timedelta(hours=get_settings().session_hours)


def _fernet() -> Fernet:
    key = get_settings().credentials_key
    if not key:
        raise RuntimeError("MUSE_CREDENTIALS_KEY is not set; cannot store integration secrets")
    return Fernet(key.encode())


def encrypt_secret(plain: str) -> bytes:
    return _fernet().encrypt(plain.encode())


def decrypt_secret(token: bytes) -> str:
    return _fernet().decrypt(bytes(token)).decode()


def content_hash(text: str) -> str:
    return hashlib.sha256(" ".join(text.split()).lower().encode()).hexdigest()
