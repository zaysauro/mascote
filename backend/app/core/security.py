"""Password hashing, session tokens and credential encryption."""
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID

import bcrypt
import jwt
from cryptography.fernet import Fernet, MultiFernet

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
_DUMMY_HASH = bcrypt.hashpw(b"mascote-dummy", bcrypt.gensalt(rounds=12)).decode()


def burn_time() -> None:
    verify_password("x", _DUMMY_HASH)


def issue_token(session_id: UUID, tenant_id: UUID, user_id: UUID, expires_at: datetime) -> str:
    s = get_settings()
    payload = {"sid": str(session_id), "tid": str(tenant_id), "sub": str(user_id),
               "exp": int(expires_at.timestamp()), "iat": int(datetime.now(UTC).timestamp())}
    return jwt.encode(payload, s.jwt_secret, algorithm=ALGO)


def _jwt_decode(token: str, required: list[str]) -> dict:
    """Verifies with the current secret, then with previous ones (rotation window)."""
    s = get_settings()
    secrets_ = [s.jwt_secret] + [x.strip() for x in s.jwt_previous_secrets.split(",") if x.strip()]
    err: Exception | None = None
    for sec in secrets_:
        try:
            return jwt.decode(token, sec, algorithms=[ALGO], options={"require": required})
        except jwt.InvalidSignatureError as e:
            err = e
    raise err or jwt.InvalidTokenError("invalid token")


def decode_token(token: str) -> dict:
    claims = _jwt_decode(token, ["sid", "tid", "sub", "exp"])
    if claims.get("typ") == "platform":
        raise jwt.InvalidTokenError("platform token used on tenant API")
    return claims


def issue_platform_token(session_id: UUID, operator_id: UUID, expires_at: datetime) -> str:
    """Operator token: different claim set ("op", typ=platform) so it can never pass as a tenant token."""
    payload = {"sid": str(session_id), "op": str(operator_id), "typ": "platform",
               "exp": int(expires_at.timestamp()), "iat": int(datetime.now(UTC).timestamp())}
    return jwt.encode(payload, get_settings().jwt_secret, algorithm=ALGO)


def decode_platform_token(token: str) -> dict:
    claims = _jwt_decode(token, ["sid", "op", "typ", "exp"])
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


def _fernet() -> MultiFernet:
    keys = [k.strip() for k in get_settings().credentials_key.split(",") if k.strip()]
    if not keys:
        raise RuntimeError("MASCOTE_CREDENTIALS_KEY is not set; cannot store integration secrets")
    return MultiFernet([Fernet(k.encode()) for k in keys])  # first key encrypts; all decrypt


def rotate_secret(token: bytes) -> bytes:
    """Re-encrypts with the first (newest) key."""
    return _fernet().rotate(bytes(token))


def encrypt_secret(plain: str) -> bytes:
    return _fernet().encrypt(plain.encode())


def decrypt_secret(token: bytes) -> str:
    return _fernet().decrypt(bytes(token)).decode()


def content_hash(text: str) -> str:
    return hashlib.sha256(" ".join(text.split()).lower().encode()).hexdigest()


# ---------------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) — platform operators ----------------
def totp_new_secret() -> str:
    import base64
    import secrets
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def totp_code(secret_b32: str, step: int) -> str:
    import base64
    import hmac
    import struct
    key = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8), casefold=True)
    digest = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    off = digest[-1] & 0x0F
    return f"{(struct.unpack('>I', digest[off:off + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def totp_match(secret_b32: str, code: str, now: float | None = None) -> int | None:
    """Returns the matching time step (±1 step of clock drift), or None."""
    import hmac
    import time
    code = (code or "").strip().replace(" ", "")
    if len(code) != 6 or not code.isdigit():
        return None
    step = int((now if now is not None else time.time()) // 30)
    for s in (step, step - 1, step + 1):
        if hmac.compare_digest(totp_code(secret_b32, s), code):
            return s
    return None
