#!/usr/bin/env bash
# Moves the BMC passwords of an installation from before the credential vault
# into it, once (ADR-0018, decision 8; docs/runbooks/credential-vault.md).
#   scripts/vault-import.sh            update the databases and import
#   scripts/vault-import.sh finalise   delete the old envelopes afterwards
# dev.sh and canary.sh run the import by themselves. It does nothing when
# there is nothing to move. The collector is stopped meanwhile.
# Set COMPOSE_PROJECT_NAME, COMPOSE_FILE and SECRETS_DIR for another stack.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${SECRETS_DIR:-$PWD/.secrets}"
[[ -s "$dir/bmc_key_v1.pem" ]] || exit 0   # installed with the vault
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}:compose.vault-import.yaml"
waiting() { docker compose exec -T postgres psql -U postgres -d dcim -XqAt -c "SELECT count(*) FROM bmc_credentials WHERE status = 'in_use' AND NOT in_vault"; }
case "${1:-import}" in
  import)
    docker compose build -q migrate
    docker compose up -d --wait postgres vault-db
    # The old API must not write while its tables change.
    docker compose stop api collector >/dev/null 2>&1
    docker compose run --rm -T --no-deps migrate
    docker compose run --rm -T --no-deps vault-migrate
    n="$(waiting)"
    [[ "$n" == 0 ]] && { echo "no credentials to import"; exit 0; }
    echo "importing $n credentials"
    docker compose run --rm -T --no-deps vault-import
    [[ "$(waiting)" == 0 ]] || { echo "some credentials were not imported" >&2; exit 1; }
    echo "Imported. Start the application, check the devices, then run: scripts/vault-import.sh finalise" ;;
  finalise)
    docker compose run --rm -T --no-deps vault-import vault finalise
    echo "Old envelopes deleted. Keep bmc_key_v1.pem off this host until the last older backup has expired, then destroy it." ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
