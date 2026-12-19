#!/usr/bin/env bash
# Mascote — restore an encrypted backup produced by scripts/backup.sh into a TARGET database.
#
#   MASCOTE_ADMIN_SERVER_URL=postgresql://postgres:...@db:5432/postgres \
#   MASCOTE_BACKUP_PASSPHRASE=... ./scripts/restore.sh [--force] <file.dump.enc> <target_db>
#
# Steps: verify <file>.sha256 -> create <target_db> if missing -> decrypt (openssl) | pg_restore.
# Safety:
#   * The target database name is mandatory: there is no default, so the live database is never chosen
#     implicitly.
#   * If the target already contains tables the script refuses, unless --force is given; with --force the
#     restore uses --clean --if-exists (drops and recreates the dumped objects in that database).
#     Objects that exist only in the target (e.g. from migrations newer than the backup) are NOT removed
#     and make later migrations fail: prefer restoring into an EMPTY (absent) database, then migrate.
# Roles: mascote_app / mascote_platform are cluster-level and are NOT part of the dump. Create them first with
#   `uv run python -m scripts.bootstrap_db` (on a fresh cluster), then restore. The restore runs with
#   --no-owner (objects belong to the restoring admin role, as after migrations) and keeps the dumped
#   GRANTs/RLS policies, so mascote_app gets exactly the privileges it had. schema_migrations is restored too,
#   so `uv run python -m scripts.migrate <url>` afterwards only applies migrations newer than the backup.
# Env:
#   MASCOTE_ADMIN_SERVER_URL   required. Admin connection to the maintenance db (e.g. .../postgres).
#   MASCOTE_BACKUP_PASSPHRASE  required. Same passphrase used for the backup.
set -euo pipefail

die() { echo "restore: $*" >&2; exit 1; }
usage() { echo "usage: $0 [--force] <mascote-....dump.enc> <target_db>" >&2; exit 2; }

FORCE=0
ARGS=()
for a in "$@"; do
  case "$a" in
    --force) FORCE=1 ;;
    -h|--help) usage ;;
    -*) die "unknown option $a" ;;
    *) ARGS+=("$a") ;;
  esac
done
[ "${#ARGS[@]}" -eq 2 ] || usage
FILE="${ARGS[0]}"
TARGET="${ARGS[1]}"

: "${MASCOTE_ADMIN_SERVER_URL:?restore: MASCOTE_ADMIN_SERVER_URL is required}"
[ -n "${MASCOTE_BACKUP_PASSPHRASE:-}" ] || die "MASCOTE_BACKUP_PASSPHRASE is not set"
export MASCOTE_BACKUP_PASSPHRASE
[[ "$TARGET" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "invalid target database name: $TARGET"
case "$TARGET" in postgres|template0|template1) die "refusing to restore into $TARGET" ;; esac
[ -f "$FILE" ] || die "backup file not found: $FILE"
[ -f "$FILE.sha256" ] || die "checksum file not found: $FILE.sha256"

for bin in psql pg_restore openssl python3; do command -v "$bin" >/dev/null || die "$bin not found"; done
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

[ -f "$FILE.hmac" ] || die "authentication file not found: $FILE.hmac"
expected_mac="$(awk '{print $1}' "$FILE.hmac")"
[ -n "$expected_mac" ] && [ "$expected_mac" = "$(backup_hmac "$FILE")" ] \
  || die "HMAC mismatch for $FILE (file altered or wrong passphrase)"
echo "restore: hmac ok"
PW="$(pg_password MASCOTE_ADMIN_SERVER_URL)"
[ -z "$PW" ] || export PGPASSWORD="$PW"
SERVER_URL="$(pg_split_url MASCOTE_ADMIN_SERVER_URL)"

# 1. Integrity
expected="$(awk '{print $1}' "$FILE.sha256")"
if command -v sha256sum >/dev/null; then actual="$(sha256sum "$FILE" | awk '{print $1}')"
else actual="$(shasum -a 256 "$FILE" | awk '{print $1}')"; fi
[ -n "$expected" ] && [ "$expected" = "$actual" ] || die "sha256 mismatch for $FILE"
echo "restore: checksum ok"

# Build the target URL from the server URL: replace the database path, keep any ?query.
query=""
case "$SERVER_URL" in *\?*) query="?${SERVER_URL#*\?}" ;; esac
base="${SERVER_URL%%\?*}"
TARGET_URL="${base%/*}/${TARGET}${query}"

psql_server() { psql --no-psqlrc -v ON_ERROR_STOP=1 -Atq --dbname="$SERVER_URL" "$@"; }

# 2. Target database
if [ "$(psql_server -c "SELECT count(*) FROM pg_database WHERE datname = '$TARGET'")" = "0" ]; then
  psql_server -c "CREATE DATABASE \"$TARGET\""
  echo "restore: created database $TARGET"
fi
tables="$(psql --no-psqlrc -Atq --dbname="$TARGET_URL" -c \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema')
     AND n.nspname NOT LIKE 'pg_toast%'")"
CLEAN=()
if [ "$tables" != "0" ]; then
  [ "$FORCE" -eq 1 ] || die "database $TARGET is not empty ($tables tables); use --force to overwrite it"
  echo "restore: --force: $TARGET has $tables tables, restoring with --clean"
  CLEAN=(--clean --if-exists)
fi

# 3. Decrypt and restore (stream; nothing decrypted touches the disk)
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:MASCOTE_BACKUP_PASSPHRASE -in "$FILE" \
  | pg_restore --no-owner --exit-on-error --single-transaction ${CLEAN[@]+"${CLEAN[@]}"} --dbname="$TARGET_URL"

psql --no-psqlrc -Atq --dbname="$TARGET_URL" -c "ANALYZE"
echo "restore: $FILE restored into $TARGET"
