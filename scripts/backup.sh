#!/usr/bin/env bash
set -euo pipefail
# Dumps contain all financial data: keep them readable by the owner only.
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Load .env defaults only when not already set in the environment
if [[ -f "${REPO_ROOT}/.env" ]]; then
  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ -z "${line}" || "${line}" =~ ^[[:space:]]*# ]] && continue
    if [[ "${line}" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      val="${val%\"}"
      val="${val#\"}"
      val="${val%\'}"
      val="${val#\'}"
      if [[ -z "${!key+x}" ]]; then
        export "${key}=${val}"
      fi
    fi
  done < "${REPO_ROOT}/.env"
fi

POSTGRES_USER="${POSTGRES_USER:-openflow}"
POSTGRES_DB="${POSTGRES_DB:-openflow}"
BACKUP_DIR="${BACKUP_DIR:-${REPO_ROOT}/backups}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-30}"
COMPOSE_SERVICE="${COMPOSE_SERVICE:-postgres}"
COMPOSE_FILE="${COMPOSE_FILE:-${REPO_ROOT}/docker-compose.yml}"

mkdir -p "${BACKUP_DIR}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_FILE="${BACKUP_DIR}/openflow_${POSTGRES_DB}_${TIMESTAMP}.dump"
TMP_FILE="${TARGET_FILE}.tmp"

cleanup() {
  rm -f "${TMP_FILE}"
}
trap cleanup EXIT

echo "Creating PostgreSQL backup for database '${POSTGRES_DB}'..."
docker compose -f "${COMPOSE_FILE}" exec -T "${COMPOSE_SERVICE}" \
  pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
  --format=custom --no-owner --no-privileges > "${TMP_FILE}"

if [[ ! -s "${TMP_FILE}" ]]; then
  echo "Error: generated backup file is empty." >&2
  exit 1
fi

mv "${TMP_FILE}" "${TARGET_FILE}"

if [[ "${BACKUP_KEEP_DAYS}" =~ ^[0-9]+$ ]] && [[ "${BACKUP_KEEP_DAYS}" -gt 0 ]]; then
  find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'openflow_*.dump' -mtime "+${BACKUP_KEEP_DAYS}" -delete
fi

SIZE_HUMAN="$(du -h "${TARGET_FILE}" | awk '{print $1}')"
echo "Backup written: ${TARGET_FILE} (${SIZE_HUMAN})"
echo "To restore:"
echo "  docker compose -f \"${COMPOSE_FILE}\" exec -T ${COMPOSE_SERVICE} pg_restore -U \"${POSTGRES_USER}\" -d \"${POSTGRES_DB}\" --clean --if-exists --no-owner --no-privileges < \"${TARGET_FILE}\""
