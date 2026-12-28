#!/usr/bin/env bash
# Backs up all databases and the ELN file storage of the running stack into this folder.
set -euo pipefail
umask 077 # the dump contains password hashes

cd "$(dirname "${BASH_SOURCE[0]}")"
TIMESTAMP="$(date +%Y-%m-%d_%H-%M-%S)"
DB_BACKUP="backup-$TIMESTAMP.sql.gz"
DATA_BACKUP="eln-data-$TIMESTAMP.tgz"
trap 'echo "==> Backup failed" >&2; rm -f "$DB_BACKUP" "$DATA_BACKUP"' ERR

echo "==> Backing up databases to $DB_BACKUP"
docker compose exec -T postgres pg_dumpall -U postgres --clean --if-exists | gzip > "$DB_BACKUP"

echo "==> Backing up eln-data to $DATA_BACKUP"
docker compose cp eln-service:/deployments/data - | gzip > "$DATA_BACKUP"

echo "==> Done"
