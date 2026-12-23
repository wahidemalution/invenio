# Security review, milestone M8

Date 2026-12-14, commit range up to tag `m8`. Method: an independent reviewer
read the code (no running system), followed by fixes with tests; an image scan
with grype; the production package run on loopback (`scripts/test-prod.sh`).
This is a review by the development side. It does not replace the owner's own
review or a penetration test.

## Update 2026-12-23: credential vault

BMC passwords moved to a separate container and database
([ADR-0018](adr/0018-credential-vault.md)). Finding 1 below now also covers TLS
trust: changing the address or the certificate always needs the password
again, and the vault refuses a password for any other target. Not done yet: an
independent penetration test.

## Findings and what was done

| # | Severity | Finding | Result |
|---|---|---|---|
| 1 | medium | Changing a BMC's address kept the stored password, so a credential manager could have it sent to a host of their choice | Fixed: a new address or port needs the username and password again (`TestEditResetsEndpointAndMonitoringRules`) |
| 2 | medium | Guessing TOTP codes: a new login gave five new guesses | Fixed: 10 wrong codes per user in 15 minutes, across sessions (`TestMFAGuessesAreLimitedPerUser`) |
| 3 | low | Turning on TOTP left other sessions of the user signed in | Fixed: they end (`TestMFAEnrollVerifyAndRecovery`) |
| 4 | low | Restore drill could leave keys behind when it stopped early | Fixed: cleanup is set before the first key is copied |
| 5 | low | A backup is encrypted but not signed, so its origin is not proven | Reduced: the restore prints the SHA-256 and refuses a mismatch with the `.sha256` file. Compare with the value on the Sistem page or an off-host log |
| 6 | low | `restore.sh` on a live stack stopped it before refusing | Fixed: checked first |
| 7 | low | Runtime database roles could write the migration log | Fixed: migration 00017 |
| 8 | low | Device names could carry chat markup into a webhook | Fixed: neutralised (`TestOneLineNeutralisesChatMarkup`) |
| 9 | low | PostgreSQL container kept all default capabilities | Fixed: five left, no new privileges |
| 10 | low | No fresh password before sensitive settings | **Open**, owner's decision: safer, but one more question each time |

A changed TLS fingerprint on the *same* address does not ask for the password:
using that would need a hostile device at the BMC's own address. The change is
in the audit log.

## Image scan (grype, 2026-12-14)

| Image | Critical | High | Remark |
|---|---|---|---|
| `invenio-dcim` (api, worker, collector, migrate) | 0 | 0 | no finding of any severity |
| `invenio-dcim-caddy` | 0 | 3 | before the OS update: 1 critical, 24 high. The three left are Go modules inside the newest Caddy release (zstd decoding, HTML parsing, JWK parsing). Our configuration uses none of them |
| `invenio-dcim-backup`, same base as PostgreSQL | 0 | 9 | three busybox bugs (`ash`, `awk`) in three packages, no fix published. They need a hostile script or input; ours are fixed |

Repeat before each release: rebuild with `docker compose build --pull --no-cache`
and scan again.

## Checked and found sound

- Sessions: cookie flags, hashed tokens, CSRF and Origin on every change, live
  stream re-checks the session.
- Site scope and permission on every route ([matrix](permission-matrix.md)).
- BMC passwords: sealed with a public key; only the collector can open them;
  never in logs, API answers, imports at rest or backups in clear text.
- Redfish: addresses limited to approved networks at every connection, no
  redirect, no proxy, certificate always verified.
- Exports cannot run formulas. Webhook and mail need TLS and follow no redirect.
- Containers: not root, read-only, no capabilities (PostgreSQL excepted, see 9);
  one published port.

## Not covered

- A real deployment: host firewall, certificate, disk encryption.
- Behaviour of real iDRACs.
- Denial of service from inside the operators' network.
