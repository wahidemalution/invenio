#!/usr/bin/env bash
# Starts the development stack. UI: https://localhost:9443 (Caddy internal CA).
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/bootstrap.sh
scripts/backup-key.sh
# An installation from before M8 has no backup role yet.
scripts/backup.sh role
scripts/vault-import.sh
docker compose up -d --build --wait --wait-timeout 180
docker compose ps
echo "Open https://localhost:${HTTPS_PORT:-9443} (accept the local development certificate)."
