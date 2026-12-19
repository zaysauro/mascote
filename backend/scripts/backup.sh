#!/usr/bin/env bash
# Mascote — encrypted logical backup of the Mascote database.
#
#   MASCOTE_ADMIN_DATABASE_URL=postgresql://postgres:...@db:5432/mascote \
#   MASCOTE_BACKUP_PASSPHRASE=... MASCOTE_BACKUP_DIR=/backups ./scripts/backup.sh
#
# Produces  $MASCOTE_BACKUP_DIR/mascote-YYYYmmddTHHMMSSZ.dump.enc   (pg_dump custom format, AES-256-CBC,
#           PBKDF2 200k iterations, random salt) and a matching .sha256 file (hash of the .enc file).
# Env:
#   MASCOTE_ADMIN_DATABASE_URL  required. Owner/admin connection to the Mascote database (read-only use).
#   MASCOTE_BACKUP_PASSPHRASE   required, >= 16 chars. Passed to openssl via env, never on the command line.
#   MASCOTE_BACKUP_DIR          default ./backups
#   MASCOTE_BACKUP_KEEP         default 14. Keep the N newest mascote-*.dump.enc files in MASCOTE_BACKUP_DIR and delete
#                            older ones (backup files only — never touches the database). 0 = keep all.
# Requires: pg_dump (same major as the server or newer), openssl >= 1.1.1, python3, sha256sum or shasum.
# Also writes <file>.hmac (HMAC-SHA256 keyed from the passphrase): restore refuses files that fail it.
set -euo pipefail
umask 077

die() { echo "backup: $*" >&2; exit 1; }

: "${MASCOTE_ADMIN_DATABASE_URL:?backup: MASCOTE_ADMIN_DATABASE_URL is required}"
[ -n "${MASCOTE_BACKUP_PASSPHRASE:-}" ] || die "MASCOTE_BACKUP_PASSPHRASE is not set"
[ "${#MASCOTE_BACKUP_PASSPHRASE}" -ge 16 ] || die "MASCOTE_BACKUP_PASSPHRASE must have at least 16 characters"
export MASCOTE_BACKUP_PASSPHRASE

DIR="${MASCOTE_BACKUP_DIR:-./backups}"
KEEP="${MASCOTE_BACKUP_KEEP:-14}"
case "$KEEP" in ''|*[!0-9]*) die "MASCOTE_BACKUP_KEEP must be a non-negative integer" ;; esac

command -v pg_dump >/dev/null || die "pg_dump not found"
command -v python3 >/dev/null || die "python3 not found"
# Keep the database password out of process listings (`ps`): move it from the URL into PGPASSWORD.
# The URL is passed to python through the environment, never as an argument.
pg_split_url() {  # $1 = name of the env var holding the URL; prints the URL without the password
  PGURL="${!1}" python3 -c '
import os, urllib.parse as u
p = u.urlsplit(os.environ["PGURL"])
host = p.hostname or ""
host = f"[{host}]" if ":" in host else host
user = (u.quote(u.unquote(p.username)) + "@") if p.username else ""
port = f":{p.port}" if p.port else ""
print(f"{p.scheme}://{user}{host}{port}{p.path}" + (f"?{p.query}" if p.query else ""))'
}
pg_password() {  # $1 = name of the env var holding the URL
  PGURL="${!1}" python3 -c '
import os, urllib.parse as u
print(u.unquote(u.urlsplit(os.environ["PGURL"]).password or ""), end="")'
}
# Authenticated integrity: HMAC-SHA256 of the encrypted file, keyed from the backup passphrase.
backup_hmac() {
  FILE_TO_MAC="$1" python3 -c '
import hashlib, hmac, os
key = hashlib.sha256(b"mascote-backup-hmac:" + os.environ["MASCOTE_BACKUP_PASSPHRASE"].encode()).digest()
h = hmac.new(key, digestmod=hashlib.sha256)
with open(os.environ["FILE_TO_MAC"], "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
print(h.hexdigest())'
}

PW="$(pg_password MASCOTE_ADMIN_DATABASE_URL)"
[ -z "$PW" ] || export PGPASSWORD="$PW"
DB_URL="$(pg_split_url MASCOTE_ADMIN_DATABASE_URL)"
command -v openssl >/dev/null || die "openssl not found"

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

mkdir -p "$DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="mascote-${STAMP}.dump.enc"
OUT="$DIR/$NAME"
TMP="$OUT.partial"
[ ! -e "$OUT" ] || die "$OUT already exists"
trap 'rm -f "$TMP"' EXIT

# --no-owner/--no-acl are applied at restore time; the dump keeps full information.
pg_dump --format=custom --compress=6 --dbname="$DB_URL" \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:MASCOTE_BACKUP_PASSPHRASE -out "$TMP"

[ -s "$TMP" ] || die "empty backup produced"
mv "$TMP" "$OUT"
trap - EXIT
printf '%s  %s\n' "$(sha256 "$OUT")" "$NAME" > "$OUT.sha256"
printf '%s  %s\n' "$(backup_hmac "$OUT")" "$NAME" > "$OUT.hmac"

SIZE="$(wc -c < "$OUT" | tr -d ' ')"
echo "backup: wrote $OUT ($SIZE bytes)"

# Retention: backup FILES only, strictly matching our naming pattern, newest first by timestamped name.
if [ "$KEEP" -gt 0 ]; then
  # shellcheck disable=SC2012
  ls -1 "$DIR" | grep -E '^mascote-[0-9]{8}T[0-9]{6}Z\.dump\.enc$' | sort -r | tail -n +"$((KEEP + 1))" \
    | while IFS= read -r old; do
        rm -f -- "$DIR/$old" "$DIR/$old.sha256" "$DIR/$old.hmac"
        echo "backup: retention removed $old"
      done
fi
