#!/usr/bin/env bash
# Encrypted PostgreSQL backups. Runs inside the backup container:
#   loop    back up when the last good backup is older than a day, watch disks
#   now     back up once
#   list    backups on the volume, newest first
#   health  container health check
# The dump goes from pg_dump straight into age. Plaintext never touches the
# disk and this container cannot decrypt what it wrote (ADR-0013).
set -euo pipefail

cd /backups
interval_h="${BACKUP_INTERVAL_HOURS:-24}"
keep_days="${BACKUP_KEEP_DAYS:-30}"
keep_min=3
base="${BACKUP_NAME:-dcim}"   # dcim: the application, vault: the credential vault
for v in "$interval_h" "$keep_days"; do
  [[ "$v" =~ ^[1-9][0-9]{0,3}$ ]] || { echo '{"level":"ERROR","msg":"BACKUP_INTERVAL_HOURS and BACKUP_KEEP_DAYS must be positive numbers"}' >&2; exit 2; }
done

log() { printf '{"time":"%s","level":"%s","role":"backup","msg":"%s"}\n' "$(date -u +%FT%TZ)" "$1" "$2"; }

db_env() {
  export PGHOST="${PGHOST:-postgres}" PGDATABASE="${PGDATABASE:-dcim}" PGUSER="${PGUSER:-dcim_backup}" PGCONNECT_TIMEOUT=5
  PGPASSWORD="$(cat "${PGPASSWORD_FILE:-/run/secrets/db_backup_password}")"
  export PGPASSWORD
}
sql() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }

# Files are named <name>-<UTC time>.dump.age; an unfinished one is always
# /backups/unfinished, so it can never be mistaken for a backup.
list() { find /backups -maxdepth 1 -type f -name "$base-*.dump.age" | sed 's|.*/||' | sort -r; }

# Callers test the result, which turns "set -e" off in here: every step that
# matters is checked on its own.
run_backup() {
  local id name size sha schema code st
  # One backup at a time, also between "loop" and "now".
  exec 9>/backups/.lock
  flock -n 9 || { log WARN "another backup is running"; return 1; }
  sql -c "UPDATE backup_runs SET status = 'failed', finished_at = now(), error_code = 'interrupted' WHERE status = 'running'" || return 1
  id="$(sql -c "INSERT INTO backup_runs DEFAULT VALUES RETURNING id")" || return 1
  if ! grep -q '^age1' /run/secrets/backup_recipient; then
    code=recipient_missing
  else
    # pg_restore reads the whole stream, so a cut-off dump fails here.
    st="$(mktemp -d)"
    code=write_failed
    if { pg_dump -Fc --no-password || touch "$st/dump_failed"; } \
       | tee >(pg_restore -f /dev/null 2>/dev/null && touch "$st/ok"; cat >/dev/null; touch "$st/checked") \
       | age -R /run/secrets/backup_recipient >/backups/unfinished; then
      for _ in $(seq 1 300); do [[ -e "$st/checked" ]] && break; sleep 0.1; done
      if [[ -e "$st/dump_failed" ]]; then code=dump_failed
      elif [[ ! -e "$st/ok" ]]; then code=verify_failed
      elif [[ ! -s /backups/unfinished ]]; then code=empty_file
      else code=""; fi
    fi
  fi
  name="$base-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
  if [[ -z "$code" ]]; then
    { sync /backups/unfinished && mv /backups/unfinished "/backups/$name" && sha256sum "/backups/$name" | sed 's|/backups/||' >"/backups/$name.sha256" && sync /backups; } || code=write_failed
  fi
  if [[ -n "$code" ]]; then
    : >/backups/unfinished || true # frees the space of the broken file
    log ERROR "backup failed: $code"
    sql -v id="$id" -v code="$code" <<<"UPDATE backup_runs SET status = 'failed', finished_at = now(), error_code = :'code' WHERE id = :'id'" || true
    return 1
  fi
  size="$(stat -c %s "/backups/$name")"
  sha="$(cut -d' ' -f1 "/backups/$name.sha256")"
  schema="$(sql -c "SELECT max(version_id) FROM goose_db_version WHERE is_applied")"
  sql -v id="$id" -v name="$name" -v size="$size" -v sha="$sha" -v schema="$schema" \
    <<<"UPDATE backup_runs SET status = 'ok', finished_at = now(), file_name = :'name', size_bytes = :size, sha256 = :'sha', schema_version = :schema WHERE id = :'id'" || return 1
  log INFO "backup finished: $name, $size bytes"
  prune
}

# Removes old files, never the newest three.
prune() {
  local f n=0
  while read -r f; do
    n=$((n + 1))
    ((n > keep_min)) || continue
    [[ -n "$(find "/backups/$f" -mtime +"$keep_days")" ]] || continue
    rm -f -- "/backups/$f" "/backups/$f.sha256"
    sql -v name="$f" <<<"UPDATE backup_runs SET removed_at = now() WHERE file_name = :'name'" || true
    log INFO "old backup removed: $f"
  done < <(list)
}

# /dbdisk is an empty volume on the same disk as the database volume.
record_storage() {
  local pair vol path total free
  for pair in database:/dbdisk backup:/backups; do
    vol="${pair%%:*}" path="${pair#*:}"
    read -r total free < <(df -P -k "$path" | awk 'NR==2 {print $2, $4}')
    sql -v vol="$vol" -v total="$total" -v free="$free" \
      <<<"INSERT INTO storage_status VALUES (:'vol', :total * 1024::bigint, :free * 1024::bigint, now())
          ON CONFLICT (volume) DO UPDATE SET total_bytes = excluded.total_bytes, free_bytes = excluded.free_bytes, checked_at = now()"
  done
}

# Due when nothing good finished within the interval. After a failure it
# waits an hour, so a full disk does not cause a new attempt every minute.
due() {
  [[ "$(sql -v h="$interval_h" <<<"SELECT NOT EXISTS (SELECT 1 FROM backup_runs WHERE status = 'ok' AND finished_at > now() - make_interval(hours => :h))
    AND NOT EXISTS (SELECT 1 FROM backup_runs WHERE status = 'failed' AND error_code NOT IN ('interrupted', 'restored_from_backup') AND finished_at > now() - interval '1 hour')")" == t ]]
}

case "${1:-loop}" in
  loop)
    trap 'exit 0' TERM INT
    db_env
    log INFO "backup loop started, every ${interval_h} h, files kept ${keep_days} days"
    while true; do
      if record_storage 2>/dev/null; then
        touch /tmp/alive
        if due; then (run_backup) || true; fi
      else
        log WARN "database not reachable"
      fi
      sleep 60 &
      wait $! || true
    done ;;
  now) db_env; run_backup ;;
  list) list ;;
  health) [[ -n "$(find /tmp/alive -mmin -5 2>/dev/null)" ]] ;;
  *) echo "usage: dcim-backup loop|now|list|health" >&2; exit 2 ;;
esac
