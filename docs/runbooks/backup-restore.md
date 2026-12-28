# Runbook: backup and restore

The `backup` and `vault-backup` containers each make one encrypted dump per day
([ADR-0013](../adr/0013-m8-production-readiness-scope.md)). Its state is on
**Pengaturan → Sistem**; the alert *Backup bermasalah* opens when the last good
backup is older than 26 hours or the last attempt failed.

## Three things you need to restore

| What | Where it is | Without it |
|---|---|---|
| `dcim-<UTC time>.dump.age` (application) | Docker volume `backups`, or `BACKUP_DIR` | nothing to restore |
| `vault-<UTC time>.dump.age` (BMC passwords) | Docker volume `vault_backups`, or `VAULT_BACKUP_DIR` | every BMC password must be entered again |
| `backup_identity.txt` (opens the file) | created in the secrets directory | the file cannot be opened, by anyone |
| `mfa_kek_v1`, `vault_key.pem`, `vault_key.pub.pem`, `vault_key_previous.pem` | secrets directory | BMC passwords and TOTP seeds are lost; inventory and history are not |

A backup on the same disk does not survive that disk. Do these once, and after
every key change:

1. Copy `backup_identity.txt` and the four key files to a password manager or
   an offline medium. Keep them apart from the backup files.
2. On a production host, then delete `backup_identity.txt` from the secrets
   directory. No container uses it.
3. Arrange a daily copy of the backup files to another machine.

## Daily use

```sh
scripts/backup.sh now         # back up both databases now
scripts/backup.sh list        # newest first
scripts/backup.sh copy DIR    # copy the newest of each out of the volume, checked
```

`BACKUP_INTERVAL_HOURS` (24) and `BACKUP_KEEP_DAYS` (30) are set in `.env`.
The newest three files are never removed, whatever their age.

Another stack: set `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` and `SECRETS_DIR`
before the command, as `scripts/demo.sh` does.

## Prove it: restore drill

```sh
scripts/restore-drill.sh      # about one minute; the running stack is only read
```

It restores the newest backup of both databases into the throwaway project `invenio-dcim-drill`,
applies migrations, opens every secret with the keys, compares row counts,
starts the API on it, and removes everything. Run it monthly and after every
upgrade. If `backup_identity.txt` is no longer on the host, put it and the four
key files in a temporary directory and run it with `DRILL_KEYS=DIR`. The script
removes its own copies, also when it fails; remove yours afterwards.

## Real restore

Into an empty database only. The script refuses one that holds tables, before it
stops anything.

1. New machine or new volume: check out the same release, put the four key
   files in `.secrets/`, run `scripts/bootstrap.sh` (it keeps what is there).
2. `scripts/restore.sh dcim-....dump.age backup_identity.txt`, then
   `scripts/restore.sh --vault vault-....dump.age backup_identity.txt`.
   Use two files of the same day: a credential that is in one and not in the
   other shows up as a difference on **Integrations → Credential Vault**.
   It prints the SHA-256 of the file. A backup is encrypted but not signed, so
   compare it with a value you kept elsewhere. If `FILE.sha256` lies beside the
   file and differs, the script refuses.
3. Read its report. `problems` must be empty and `secrets_failed` 0; for the vault `failed` must
   be 0.
4. Start the application as usual.

To replace a damaged database on the same machine, first keep the old volume:
`docker compose down`, then rename or copy the `pgdata` volume. Never delete it
before the restored application has been checked.

What the restore changes on purpose: all sessions end (everyone signs in
again), queued notifications are cancelled, unfinished BMC jobs fail, and an
audit event `system.restored` is written. Data newer than the backup is gone.
Monitoring resumes by itself.

## When a backup fails

| Text on the page | Cause | Do |
|---|---|---|
| Berkas tidak bisa ditulis | disk full or `BACKUP_DIR` not owned by uid 70 | free space; `chown 70:70 DIR` |
| Database tidak selesai dibaca | database stopped, or the backup role is missing | `scripts/backup.sh role`, then `now` |
| Isi backup tidak lolos pemeriksaan | stream was cut or damaged | `now`; if it repeats, check the disk |
| Kunci enkripsi backup belum ada | `backup_recipient.txt` is empty | `scripts/backup-key.sh`, restart `backup` |

After a failure the container waits one hour before it tries again.

## Limits

- Up to 24 hours of data can be lost. There is no point-in-time recovery.
- The host disk is not encrypted by this application.
