# ADR-0013: M8 production readiness: backups, notifications, system status

Status: Accepted (deviations listed at the end, written before implementation)

## Context

Plan sections 14 and 16 (T57 to T60) ask for encrypted backups with a proven
restore, retention that fails safely, alerts about the platform itself, a load
report and a release package. Outgoing notifications were moved here from M6.
The owner works alone on one host, has not chosen a mail relay or webhook, and
must be able to check the result in the browser.

## Decisions

1. **Backups run in their own container** (`postgres` image plus `age`). It
   streams `pg_dump -Fc` through `age` to the recipient's public key, so no
   plaintext dump touches the disk and the host that makes backups cannot read
   them. The age identity (recovery key) is not mounted in any service. The
   same stream is parsed by `pg_restore` before the file gets its final name,
   so a truncated dump is never reported as a success.
2. **Own database role** `dcim_backup`: `pg_read_all_data` and `BYPASSRLS`,
   and write access only to its status tables. Secrets inside the dump stay
   envelope-encrypted (ADR-0004); the MFA and BMC keys are never in a backup
   and must be kept separately.
3. **Schedule**: a backup when the last good one is older than 24 h (RPO 24 h,
   provisional). Files older than 30 days are removed, but the newest three
   good files always stay.
4. **Restore** goes only into an empty database. `after-restore.sql` then ends
   all sessions, drops poll leases, fails running jobs and cancels unsent
   notifications. `dcim restore-check` proves that every active secret opens
   with the separately kept keys and that the data is consistent. A drill
   script does all of this in a throwaway project.
5. **Platform alerts** join the existing engine as global rules:
   `backup_overdue`, `partition_missing`, `retention_stalled`, `storage_low`,
   `notify_failed`. Free space is measured by the backup container on its own
   volume and on an empty volume beside the database volume; it never mounts
   database files.
6. **Notifications** use an outbox in PostgreSQL. The worker writes rows in the
   same transaction as the alert and sends them grouped in one message per
   channel and run, at least once. Two channels: a generic HTTPS webhook (JSON
   with a `text` field, which Slack, Mattermost and Google Chat accept; with a
   chat id it fits the Telegram bot API) and SMTP with TLS. Both are off until
   the operator configures them. URL and password are read from files only.
   Alerts under maintenance, acknowledged alerts and `notify_failed` itself
   are not sent.
7. **System page** (`/settings/system`, permission `system.read`) shows
   backups, storage, processes, partitions and notification channels. A test
   message needs `system.manage`.
8. **Load test** uses one mock container that answers for many addresses of
   198.18.0.0/15 (RFC 2544 benchmark range) on an internal Docker network.

9. **A BMC password does not follow an address.** Changing the host or port
   needs the username and password again; otherwise a credential manager could
   have the stored password sent to a host of their choice. A new TLS setting on
   the same address does not need it: abusing that takes a hostile device at the
   BMC's own address, and the change is in the audit log.
10. **Runtime roles cannot write** `goose_db_version` and `schema_identity`
    (migration 00017).

11. **Classic key exchange towards BMCs.** The collector offers X25519, P-256
    and P-384 only. Go's default adds a post-quantum key share; the first real
    iDRAC9 (R640) never answered that larger ClientHello (2 of 2 attempts timed
    out, 2 of 2 without it took about 0.15 s). Certificate and pin checks are
    unchanged. Cost: recorded BMC traffic has no post-quantum protection, so
    keep the management network separate.

12. **Hardware log under the manager.** A real iDRAC9 has no `LogServices` on
    the system. The collector then reads the manager's `Sel` log, if that
    manager serves one system. The lifecycle log is not read: it records every
    login, also ours.

## Deviations and gaps

- No WAL archiving or point-in-time recovery; RPO is 24 h until the owner
  decides otherwise.
- No Prometheus endpoint. The system page and platform alerts cover the same
  signals; add it when the owner runs a Prometheus server.
- Audit, alerts and hardware events are kept without a limit. The plan's
  365 days is a default "subject to org requirements"; deleting audit records
  needs the owner's decision.
- Copying backups to another machine is the operator's task (runbook).
- Power-control rows of the acceptance matrix do not apply (ADR-0012).
