# Runbook: local development stack

Requirements: Docker Engine with Compose v2. `make` is optional.

## Start

```sh
scripts/dev.sh          # or: make dev
```

This creates `.secrets/` on first run, builds images, runs migrations, and
waits until every service is healthy. Open <https://localhost:9443> and accept
the local certificate (Caddy internal CA).

On a fresh database, create the first account before signing in:
[first administrator](first-admin-and-keys.md).

## Check health

```sh
docker compose ps
curl -sk https://localhost:9443/health/ready
```

`/health/ready` returns 503 with `"database":"schema_outdated"` if migrations
have not run, or `"unavailable"` if PostgreSQL is down.

## Logs

```sh
docker compose logs -f api worker collector
```

Logs are JSON. Secret-looking keys are redacted by the logger.

## Stop

```sh
docker compose down        # keeps data
docker compose down -v     # also deletes the database volume
```

## Tests

```sh
scripts/test.sh            # Go unit + integration + frontend, CPU/RAM capped
scripts/test-e2e.sh        # full stack + Playwright, isolated project
```

## Secrets

`.secrets/` is created once and reused. Since M1 it also holds the key files
`mfa_kek_v1`, `bmc_key_v1.pem` and `bmc_key_v1.pub.pem`; an older `kek_v1` is
removed by `scripts/bootstrap.sh`. Deleting it while the `pgdata` volume
still exists breaks database logins: run `docker compose down -v` first, then
`scripts/bootstrap.sh`.

## Frontend hot reload (optional)

```sh
docker compose --profile web-dev up web-dev
```

Open <http://127.0.0.1:5173>; API calls are proxied to the `api` service.
