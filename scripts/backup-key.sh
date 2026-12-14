#!/usr/bin/env bash
# Creates the key pair for backups in a secrets directory (default .secrets),
# once. backup_recipient.txt is public and is given to the backup container.
# backup_identity.txt opens every backup: in production move it off this host.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${1:-$root/.secrets}"
if [[ -s "$dir/backup_recipient.txt" ]]; then
  echo "keep    backup_recipient.txt"
  exit 0
fi
image="invenio-dcim-backup:${IMAGE_TAG:-dev}"
docker build -q -t "$image" -f "$root/deploy/docker/backup.Dockerfile" "$root" >/dev/null
umask 077
run=(docker run --rm -i --network none --read-only --cap-drop ALL)
"${run[@]}" --entrypoint age-keygen "$image" >"$dir/backup_identity.txt" 2>/dev/null
# A key that cannot open what it closes must never be used for a backup. The
# recipient is written last: without it the next run starts over.
recipient="$("${run[@]}" --entrypoint age-keygen "$image" -y <"$dir/backup_identity.txt")"
got="$(echo probe | "${run[@]}" --entrypoint age "$image" -r "$recipient" |
  "${run[@]}" -u "$(id -u):$(id -g)" -v "$dir/backup_identity.txt:/id:ro" --entrypoint age "$image" -d -i /id)"
[[ "$got" == probe ]] || { echo "the backup key could not be created" >&2; exit 1; }
printf '%s\n' "$recipient" >"$dir/backup_recipient.txt"
chmod 644 "$dir/backup_recipient.txt"
echo "created backup_identity.txt / backup_recipient.txt"
