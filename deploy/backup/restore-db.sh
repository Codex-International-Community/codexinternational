#!/usr/bin/env bash
set -euo pipefail

# Disaster Recovery restore script: downloads a PostgreSQL .sql.gz backup
# from Cloudflare R2 (or uses a local file path) and restores it into the
# running PostgreSQL container.
#
# Usage:
#   ./restore-db.sh <r2-key-or-local-file> [--yes]
# Example:
#   ./restore-db.sh backups/postgres/codexinternational_20261201_050000.sql.gz --yes
#   ./restore-db.sh /home/rallc/backups/codexinternational/codexinternational_20261201_050000.sql.gz --yes

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <r2-key-or-local-file> [--yes]" >&2
  exit 1
fi

TARGET="$1"
AUTO_YES="${2:-}"
PROJECT_DIR="${PROJECT_DIR:-/home/rallc/projects/codexinternational}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-codexter-postgres}"

if [[ -f "${PROJECT_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${PROJECT_DIR}/.env"
  set +a
fi

PG_USER="${POSTGRES_USER:-codexter}"
PG_DB="${POSTGRES_DB:-codexinternational}"

if [[ "${AUTO_YES}" != "--yes" ]]; then
  echo "WARNING: This will restore '${TARGET}' into database '${PG_DB}' in container '${CONTAINER_NAME}'."
  read -r -p "Type 'RESTORE' to continue: " CONFIRM
  if [[ "${CONFIRM}" != "RESTORE" ]]; then
    echo "[restore-db] Aborted."
    exit 1
  fi
fi

CLEANUP_TMP=""
LOCAL_FILE=""

if [[ -f "${TARGET}" ]]; then
  LOCAL_FILE="${TARGET}"
else
  : "${R2_BACKUP_BUCKET:?R2_BACKUP_BUCKET must be set in .env}"
  : "${R2_ACCOUNT_ID:?R2_ACCOUNT_ID must be set in .env}"
  : "${R2_ACCESS_KEY_ID:?R2_ACCESS_KEY_ID must be set in .env}"
  : "${R2_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY must be set in .env}"

  LOCAL_FILE="/tmp/codexter_restore_$(date -u +%Y%m%d_%H%M%S).sql.gz"
  CLEANUP_TMP="${LOCAL_FILE}"

  echo "[restore-db] Downloading ${TARGET} from R2 bucket ${R2_BACKUP_BUCKET}..."
  LOCAL_FILE="${LOCAL_FILE}" \
  TARGET_BUCKET="${R2_BACKUP_BUCKET}" \
  R2_ACCOUNT_ID="${R2_ACCOUNT_ID}" \
  R2_ACCESS_KEY_ID="${R2_ACCESS_KEY_ID}" \
  R2_SECRET_ACCESS_KEY="${R2_SECRET_ACCESS_KEY}" \
  R2_KEY="${TARGET}" \
  python3 - <<'PY'
import datetime
import hashlib
import hmac
import os
import urllib.request

out_path = os.environ["LOCAL_FILE"]
bucket = os.environ["TARGET_BUCKET"]
account_id = os.environ["R2_ACCOUNT_ID"]
access_key = os.environ["R2_ACCESS_KEY_ID"]
secret_key = os.environ["R2_SECRET_ACCESS_KEY"]
key = os.environ["R2_KEY"]

host = f"{account_id}.r2.cloudflarestorage.com"
endpoint = f"https://{host}/{bucket}/{key}"
region = "auto"
service = "s3"

now = datetime.datetime.now(datetime.timezone.utc)
amz_date = now.strftime("%Y%m%dT%H%M%SZ")
date_stamp = now.strftime("%Y%m%d")
payload_hash = hashlib.sha256(b"").hexdigest()

canonical_uri = f"/{bucket}/{key}"
canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
signed_headers = "host;x-amz-content-sha256;x-amz-date"
canonical_request = f"GET\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"
string_to_sign = f"AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{hashlib.sha256(canonical_request.encode()).hexdigest()}"

def sign(k, msg):
    return hmac.new(k, msg.encode("utf-8"), hashlib.sha256).digest()

k_date = sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
k_region = sign(k_date, region)
k_service = sign(k_region, service)
k_signing = sign(k_service, "aws4_request")
signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

auth_header = (
    f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
    f"SignedHeaders={signed_headers}, Signature={signature}"
)

req = urllib.request.Request(
    endpoint,
    method="GET",
    headers={
        "Host": host,
        "x-amz-date": amz_date,
        "x-amz-content-sha256": payload_hash,
        "Authorization": auth_header,
    },
)
with urllib.request.urlopen(req, timeout=120) as resp:
    if resp.status != 200:
        raise RuntimeError(f"R2 download failed with status {resp.status}")
    with open(out_path, "wb") as f:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
PY
fi

trap 'if [[ -n "${CLEANUP_TMP}" ]]; then rm -f "${CLEANUP_TMP}"; fi' EXIT

echo "[restore-db] Verifying gzip integrity..."
gzip -t "${LOCAL_FILE}"

echo "[restore-db] Restoring into ${PG_DB} on ${CONTAINER_NAME}..."
gunzip -c "${LOCAL_FILE}" | docker exec -i "${CONTAINER_NAME}" psql -v ON_ERROR_STOP=1 -U "${PG_USER}" -d "${PG_DB}"
echo "[restore-db] Restore completed successfully."
