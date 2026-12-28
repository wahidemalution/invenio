#!/usr/bin/env bash
# Load test with synthetic BMCs (plan T60). Own project, own database; the
# mock network is internal and uses the benchmark range 198.18.0.0/15.
#   scripts/load-test.sh up 500      start and enrol 500 devices
#   scripts/load-test.sh measure 600 measure polling, API and growth for 600 s
#   scripts/load-test.sh faults 10 5 10 % hang, 5 % refuse the password
#   scripts/load-test.sh failures    stop the database, kill collector and worker
#   scripts/load-test.sh down
# Tune with COLLECTOR_WORKERS, COLLECTOR_POLL_SITE_CAP and LOAD_SITES.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-load COMPOSE_FILE=compose.yaml:compose.load.yaml
export SECRETS_DIR="$PWD/.secrets-load" HTTPS_PORT=0 APP_PUBLIC_URL=https://localhost:9445 LOG_LEVEL="${LOG_LEVEL:-warn}"
export LOAD_DEVICES="${LOAD_DEVICES:-$(cat "$SECRETS_DIR/devices" 2>/dev/null || echo 500)}"
sql() { docker compose exec -T postgres psql -U postgres -d dcim -XqAt -F ' ' "$@"; }
node_run() { # script, extra docker arguments
  local s="$1"; shift
  docker run --rm --network invenio-dcim-load_backend --cpus 1 --memory 256m --read-only -u "$(id -u):$(id -g)" \
    -e ORIGIN="$APP_PUBLIC_URL" "$@" -v "$PWD/scripts/$s:/s.mjs:ro" node:24.21.0-bookworm-slim node /s.mjs
}
case "${1:-}" in
  up)
    export LOAD_DEVICES="${2:-500}"
    docker compose down -v --remove-orphans >/dev/null 2>&1
    scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null
    scripts/backup-key.sh "$SECRETS_DIR" >/dev/null
    echo "$LOAD_DEVICES" >"$SECRETS_DIR/devices"
    docker compose up -d --build --wait --wait-timeout 180 postgres migrate api vault worker collector backup farm 2>&1 | grep -i error || true
    docker compose up farm-net >/dev/null 2>&1
    # Every claim is logged by a trigger in this throwaway database only, so
    # the start delay and duration of each poll are measured, not estimated.
    sql <<'SQL'
CREATE UNLOGGED TABLE load_polls (fence bigint PRIMARY KEY, grp text, due timestamptz, claimed timestamptz, done timestamptz, failures int);
CREATE FUNCTION load_polls_log() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
  IF NEW.lease_owner IS NOT NULL AND NEW.fence <> OLD.fence THEN
    INSERT INTO public.load_polls VALUES (NEW.fence, NEW.grp, OLD.next_due_at, clock_timestamp());
  ELSIF NEW.lease_owner IS NULL AND OLD.lease_owner IS NOT NULL THEN
    UPDATE public.load_polls SET done = clock_timestamp(), failures = NEW.failures WHERE fence = OLD.fence;
  END IF; RETURN NULL; END $$;
CREATE TRIGGER load_polls_log AFTER UPDATE ON poll_schedules FOR EACH ROW EXECUTE FUNCTION load_polls_log();
SQL
    printf 'FAKE_PASSWORD_load_0\n' | docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username load -display Load >/dev/null 2>&1
    node_run load-seed.mjs -e SITES="${LOAD_SITES:-2}" ;;
  faults)
    docker run --rm --network invenio-dcim-load_backend node:24.21.0-bookworm-slim \
      node -e "fetch('http://farm:9100/faults?hang=$2&auth=$3',{method:'POST'}).then(r=>{if(!r.ok)throw new Error(r.status)})"
    echo "faults: $2 % hang, $3 % wrong password" ;;
  measure)
    secs="${2:-600}"
    size="SELECT pg_database_size('dcim') - pg_total_relation_size('load_polls')"
    s0="$(sql -c "$size")"; start="$(sql -c 'SELECT now()')"
    cpu() { docker compose exec -T "$1" cat /sys/fs/cgroup/cpu.stat 2>/dev/null | awk '/usage_usec/ {print $2}'; }
    pg0="$(cpu postgres)"
    node_run load-api.mjs -e SECONDS="$((secs / 2))" &
    sleep "$secs"; wait || true
    echo "postgres CPU: $(( ($(cpu postgres) - pg0) / secs / 10000 )) % of one core"
    docker stats --no-stream --format '{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}}' | grep invenio-dcim-load
    echo "group polls start-delay-p50 p95 p99 within-15s duration-p50 p95 failed"
    sql -v start="$start" <<'SQL'
SELECT coalesce(grp, 'ALL'), count(*), round(extract(epoch FROM percentile_cont(.5) WITHIN GROUP (ORDER BY claimed - due))::numeric, 1),
  round(extract(epoch FROM percentile_cont(.95) WITHIN GROUP (ORDER BY claimed - due))::numeric, 1), round(extract(epoch FROM percentile_cont(.99) WITHIN GROUP (ORDER BY claimed - due))::numeric, 1),
  round(100.0 * count(*) FILTER (WHERE claimed - due <= interval '15 s') / count(*), 1) || '%',
  round(extract(epoch FROM percentile_cont(.5) WITHIN GROUP (ORDER BY done - claimed))::numeric, 2), round(extract(epoch FROM percentile_cont(.95) WITHIN GROUP (ORDER BY done - claimed))::numeric, 2),
  count(*) FILTER (WHERE failures > 0)
FROM load_polls WHERE claimed >= :'start'::timestamptz GROUP BY ROLLUP (grp) ORDER BY 1;
SQL
    echo "fresh telemetry: $(sql -c "SELECT count(*) FILTER (WHERE last_success_at > now() - interval '210 s') || ' of ' || count(*) FROM bmc_snapshots WHERE grp = 'telemetry'")"
    echo "due and waiting now: $(sql -c "SELECT count(*) FROM poll_schedules WHERE next_due_at < now() AND lease_owner IS NULL AND (paused_until IS NULL OR paused_until < now())")"
    s1="$(sql -c "$size")"
    echo "database: $((s1 / 1048576)) MB, grows $(( (s1 - s0) * 86400 / secs / 1048576 )) MB per day at this rate"
    sql -c "SELECT 'samples in window: ' || count(*) FROM metric_samples WHERE sample_at >= '$start'"
    sql -c "SELECT 'open alerts: ' || rule || ' ' || count(*) FROM alerts WHERE status <> 'resolved' GROUP BY rule" ;;
  failures)
    done_since() { sql -c "SELECT count(*) FROM load_polls WHERE done > now() - interval '10 s' AND failures = 0"; }
    # Seconds until polling is back at half its normal rate.
    recover() { local t=$SECONDS; until (( $(done_since 2>/dev/null || echo 0) >= $1 / 2 )); do sleep 1; (( SECONDS - t < 300 )) || { echo "NOT recovered"; return 1; }; done; echo "$((SECONDS - t)) s"; }
    ready() { docker compose exec -T api /usr/local/bin/dcim healthcheck http://127.0.0.1:8080/health/ready >/dev/null 2>&1 && echo ready || echo "not ready"; }
    fresh() { sql -c "SELECT count(*) FILTER (WHERE last_success_at > now() - interval '210 s') || ' of ' || count(*) FROM bmc_snapshots WHERE grp = 'telemetry'"; }
    restarts() { docker compose ps -aq api worker collector | xargs docker inspect -f '{{.Name}}={{.RestartCount}}' | tr '\n' ' '; }
    # Every poll must have ended once, and no two polls of one endpoint and
    # group may have stored a sample with the same time.
    dup() { sql -c "SELECT count(*) FROM (SELECT 1 FROM metric_samples GROUP BY endpoint_id, metric_key, scope, sample_at HAVING count(*) > 1) d"; }
    base="$(done_since)"; echo "normal: $base polls in 10 s, fresh $(fresh)"
    docker compose stop -t 30 postgres >/dev/null 2>&1; sleep 45; echo "database stopped 45 s: API $(ready)"
    docker compose start postgres >/dev/null 2>&1; echo "database back: polling recovered after $(recover "$base"), API $(ready)"
    docker compose kill -s KILL postgres >/dev/null 2>&1; docker compose start postgres >/dev/null 2>&1
    echo "database killed and started: polling recovered after $(recover "$base")"
    docker compose kill -s KILL collector >/dev/null 2>&1; sleep 120
    echo "collector dead for 2 min: API $(ready), fresh $(fresh)"
    sql -c "SELECT 'alert: ' || rule || ' ' || status FROM alerts WHERE rule IN ('collector_offline', 'poll_lag') AND status <> 'resolved'"
    docker compose start collector >/dev/null 2>&1; echo "collector back: recovered after $(recover "$base")"
    docker compose kill -s KILL worker >/dev/null 2>&1; sleep 60; docker compose start worker >/dev/null 2>&1
    sleep 150; echo "worker back after 60 s: fresh $(fresh)"
    echo "left leased too long: $(sql -c "SELECT count(*) FROM poll_schedules WHERE lease_expires_at < now() - interval '30 s'"), duplicate samples: $(dup)"
    echo "automatic restarts: $(restarts)"
    sql -c "SELECT 'alert: ' || rule || ' ' || status || ' ' || count(*) FROM alerts GROUP BY rule, status ORDER BY 1" ;;
  psql) shift; sql "$@" ;;
  compose) shift; docker compose "$@" ;;
  down) docker compose down -v --remove-orphans ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
