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

case "$target" in
  go-unit|go-integration|web-unit) run "$target" ;;
  all) run go-unit; run go-integration; run web-unit ;;
  *) echo "unknown target $target"; exit 2 ;;
esac
