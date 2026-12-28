# Release and canary checklist

Nothing here is ticked in advance. Steps 1 to 3 can be done without hardware.

## 1. Package

- [ ] `scripts/test.sh`, `scripts/test-e2e.sh` and `scripts/test-prod.sh` pass on the tagged commit
- [ ] image scan repeated ([security review](security-review.md))
- [ ] owner has read the known limitations below

## 2. Host

- [ ] separate machine or VM, NTP on, firewall as in the [deployment guide](runbooks/deployment.md)
- [ ] certificate from the organisation's CA, valid for more than 30 days
- [ ] second administrator account exists, both with TOTP
- [ ] `ALLOWED_CLIENT_CIDRS` holds only the operators' networks; a computer outside them gets no answer
- [ ] `BACKUP_DIR` and `VAULT_BACKUP_DIR` on another disk, daily copy to another machine arranged

## 3. Recovery

- [ ] `backup_identity.txt` and key files stored off the host, then the identity removed from it
- [ ] `vault-ca/ca.key` and `vault-old-keys` moved off the host
- [ ] `scripts/restore-drill.sh` passed on this host
- [ ] a test notification arrived, or the owner decided to work without

## 4. Canary: one server, then five

Needs the owner's written permission per device. Reading only.
`scripts/canary.sh` runs the production package for this on loopback
(https://localhost:9445); `scripts/canary.sh pause` stops reading at once.
The owner adds a server with `scripts/canary-add-server.py ADDRESS` in a
terminal: it shows the BMC's certificate to compare with the browser, fills in
the inventory with the owner's login, and tests the BMC once. Comparing over
the same network does not rule out an interception on that network; reading the
fingerprint on the BMC's own console does.

- [ ] a read-only iDRAC account per server, each with its own password
- [ ] approve only the management network of these servers
- [ ] one server for 24 hours: compare watts, temperatures, memory and disk
      status with the iDRAC page; write the result in the
      [compatibility matrix](compatibility-matrix.md)
- [ ] iDRAC page still reacts normally; its session list does not grow
- [ ] one of each model for 7 days: no unexplained gaps, no false alerts
- [ ] stop test: `docker compose stop collector`, pages mark data as stale

## 5. Growing

- [ ] add servers in groups of at most 50 and look at **Sistem → Proses** for late polls
- [ ] raise `COLLECTOR_WORKERS` by the [load report](load-report.md) before the count needs it

Stop and turn monitoring off for a device when its iDRAC becomes slow,
restarts, or shows readings of another server.

## Known limitations

- Up to 24 hours of data can be lost; no point-in-time recovery.
- One host, no failover. While it is down nothing is recorded.
- Audit, alerts and hardware events are kept for ever; the owner decides on a limit.
- A fresh password is not asked again for sensitive settings within a session.
- Login limits are kept in memory and start over when the API restarts.
- No power control, by decision.
- No real hardware verified.
