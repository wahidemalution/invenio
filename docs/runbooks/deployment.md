# Runbook: production deployment, upgrade and rollback

Deployment needs the owner's approval. Nothing here has been run on a
production host yet; `scripts/test-prod.sh` runs the same package on loopback.

## Host

- Linux with Docker Engine and Compose v2. Size: [load report](../load-report.md).
- Its own machine or VM, not the host of the existing DCIM.
- Time synchronised (NTP). Disk encryption is recommended: the database holds
  inventory in clear text; only BMC passwords and TOTP seeds are encrypted.

## Firewall

| From | To | Port | Why |
|---|---|---|---|
| operators' network | this host | 443/tcp | the application |
| nobody | `vault`, databases, collector | none | no port is published; reachable only inside Docker |
| this host | BMC management networks | 443/tcp | Redfish, read-only |
| this host | webhook or mail relay | 443, 465 or 587/tcp | only with notifications |

Block everything else. The collector container joins the Docker network
`management`; the application dials only addresses inside the networks approved
per site, but the host firewall is the second lock. Example, with the subnet of
`docker network inspect <project>_management`:

```sh
iptables -I DOCKER-USER -s <management subnet> ! -d <BMC network> -j DROP
iptables -I DOCKER-USER -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
```

Docker's published ports can bypass `ufw`. Limit who reaches the application in
the same chain, and set the same networks in `ALLOWED_CLIENT_CIDRS`, which
Caddy checks as a second lock:

```sh
iptables -I DOCKER-USER -i <outside interface> -p tcp -m conntrack --ctorigdstport 443 --ctdir ORIGINAL ! -s <operators' network> -j DROP
```

Caddy sees the real address of other machines. It sees connections from this
host itself, or from other containers on it, as Docker's gateway address. Do
not put Docker's networks (172.16.0.0/12) in `ALLOWED_CLIENT_CIDRS`: if Docker
ever runs with a proxy that hides addresses, that would let everybody in.

## First installation

1. `git checkout <tag>`; `scripts/bootstrap.sh`; `scripts/backup-key.sh`.
2. Put the organisation's certificate in `.secrets/tls_cert.pem` (with chain)
   and `.secrets/tls_key.pem`.
3. `.env`: `APP_PUBLIC_URL=https://<name>`, `SITE_ADDRESS=<name>`,
   `BIND_ADDRESS=<interface address>`, `HTTPS_PORT=443`,
   `ALLOWED_CLIENT_CIDRS="<network> <network>"`, and `BACKUP_DIR` and
   `VAULT_BACKUP_DIR` (two directories) on another disk (`chown 70:70`).
4. `export COMPOSE_FILE=compose.yaml:compose.prod.yaml` (plus
   `:compose.notify.yaml` for notifications), then
   `docker compose up -d --build --wait`.
5. Create the administrator ([guide](first-admin-and-keys.md)), turn on TOTP.
6. `scripts/backup.sh now`, then `scripts/restore-drill.sh`.
7. Move `backup_identity.txt` and key copies off the host
   ([guide](backup-restore.md)).

Start with a few servers, not all: [release checklist](../release-checklist.md).

## Upgrade

1. `scripts/backup.sh now` and `scripts/backup.sh copy DIR`.
2. Note the running commit: `git rev-parse HEAD`.
3. `git checkout <new tag>`, `docker compose up -d --build --wait`. Migrations
   run first; the API starts only when they succeeded.
4. Check **Pengaturan → Sistem**, one rack and one power chart.

The installation from before M8 has no backup role: run `scripts/backup-key.sh`
and `scripts/backup.sh role` once, before step 3.

An installation from before the credential vault: see
[moving existing passwords](credential-vault.md#moving-existing-passwords),
between steps 2 and 3.

## Rollback

Migrations only go forward. Which way back depends on the schema version
(**Sistem → Versi skema database**) before and after:

- Same version: `git checkout <old commit>`, `docker compose up -d --build`.
- Newer version: the old API reports *not ready*. Restore the backup of step 1
  into an empty database with the old release checked out
  ([guide](backup-restore.md)). Everything entered since then is lost, so decide
  quickly or fix forward.

## Stop switch

Stop reading BMCs at once: `docker compose stop collector`. The pages keep
working with the last data, marked as stale. One server: turn monitoring off on
its BMC tab. There is no power control in this product
([ADR-0012](../adr/0012-no-power-control.md)).
