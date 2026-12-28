#!/usr/bin/env bash
# Runs unit and integration tests in Docker with CPU/RAM limits.
# Usage: scripts/test.sh [go-unit|go-integration|web-unit|all]
set -euo pipefail
cd "$(dirname "$0")/.."
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"
scripts/bootstrap.sh "$PWD/.secrets-test" >/dev/null
compose=(docker compose -f compose.test.yaml)
target="${1:-all}"

cleanup() { "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT

run() {
  echo "### $1"
  "${compose[@]}" run --rm "$1"
}

# Three groups at the same time, each with its own databases. Output is shown
# group by group; any failure fails the run.
integration() {
  local groups=(
    "./internal/httpapi/..."
    "./internal/collector/... ./internal/vault/... ./internal/vaultimport/..."
    "./internal/store/... ./internal/auth/... ./internal/inventory/..."
  ) pids=() rc=0 i logs
  logs="$(mktemp -d)"
  echo "### go-integration (3 groups)"
  "${compose[@]}" up -d --wait test-postgres >/dev/null 2>&1
  "${compose[@]}" run --rm go-cache-init >/dev/null 2>&1
  for i in 0 1 2; do
    # shellcheck disable=SC2086
    TEST_DATABASE="$([[ $i -eq 0 ]] || echo $((i + 1)))" "${compose[@]}" run --rm -T --no-deps go-integration \
      bash /src/scripts/ci/go-integration.sh ${groups[$i]} >"$logs/$i" 2>&1 &
    pids+=($!)
  done
  for i in 0 1 2; do
    wait "${pids[$i]}" || { rc=1; echo "### FAILED: ${groups[$i]}"; }
    cat "$logs/$i"
  done
  rm -rf "$logs"
  return "$rc"
}

case "$target" in
  go-unit|web-unit) run "$target" ;;
  go-integration) integration ;;
  all) run go-unit; integration; run web-unit ;;
  *) echo "unknown target $target"; exit 2 ;;
esac
