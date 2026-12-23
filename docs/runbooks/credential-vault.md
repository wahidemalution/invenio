# Runbook: credential vault

BMC passwords live in the `vault` container and its own database
([ADR-0018](../adr/0018-credential-vault.md)). The application can store them,
the collector can ask for one at each login, and nobody can read them on a
page. Needs `credentials.manage` for the site.

## Daily use

1. **Settings → Credential Vault → Add credential**: a label such as
   `DL-RW121`, the site, the BMC address, its certificate fingerprint and login.
   No address and no password hint in the label.
2. **Devices → Add device → BMC credential**, or **Register BMC** on an
   existing device: choose the label. The collector tests the login at once.

One credential works for one device. After its first login it never moves to
another. The pencil in the list edits label, address, certificate and login in one
form. A new label needs no password; anything else does. Changing one that is in
use tests the connection again and turns monitoring of that device off until you
turn it on. Removing the BMC erases the password for good.

The credential's own page shows who asked for the password and when.

## The vault does not answer

Alert *Credential vault unavailable*. Running BMC sessions continue, new logins
wait, and nothing can be added. There is no way around the vault.

1. `docker compose ps vault vault-db` and `docker compose logs --tail 50 vault`.
2. *certificate has expired*: see [certificates](#certificates).
3. Database stopped or its disk full: fix that; the vault reconnects by itself.
4. Database lost: [restore](backup-restore.md#real-restore) with `--vault`.

## Alert: vault and application disagree

A credential differs between the two databases in two checks in a row: after
restoring only one of them, after a crash at a bad moment, or because somebody
changed a database by hand. Rule out the last one first, using **Audit** and
the credential's vault log.

- The application knows it, the vault does not: rotate the password on the
  device, or remove its BMC and register it again.
- The vault holds one the application no longer knows: erase it with
  `docker compose exec vault /usr/local/bin/dcim vault retire ID`.

## Alert: release refused

The collector asked for a password more than 12 times in an hour for one
credential, or for one that is not in use. Look at the vault log of the device.
Many refusals without a restart or test behind them mean that somebody may be
using the collector's certificate: stop the collector, renew the certificates
and rotate the BMC passwords that were released.

## Change the key

Yearly, and at once when `vault_key.pem` may have been seen by somebody.

```sh
scripts/vault-key.sh rotate
```

Every stored password moves to the new key; nobody types one again. Then move
`vault-old-keys` out of the secrets directory: backups from before today need
that key. If the key leaked together with a database or backup, rotate the BMC
passwords too: a new key does not protect a copy somebody already has.

## Certificates

They last one year. *Vault certificate expiring* opens 30 days before.

```sh
scripts/vault-certs.sh .secrets renew
docker compose up -d --no-deps --force-recreate --wait vault
docker compose up -d --no-deps --force-recreate --wait api collector
```

`vault-ca/ca.key` signs them. Keep that directory offline and bring it back
only to renew.

## Moving existing passwords

Once, on an installation from before the vault. Try it on a copy first.

1. `scripts/backup.sh now` and `scripts/backup.sh copy DIR`, with the old
   release still checked out.
2. Check out the new release. `scripts/bootstrap.sh` adds the vault's secrets
   and keeps `bmc_key_v1.pem`.
3. `scripts/vault-import.sh`. It stops the API and the collector, moves each
   password, reads it back and compares.
4. `docker compose up -d --build --wait`. Check a few devices: **Test
   connection** on the BMC tab.
5. When all is well: `scripts/vault-import.sh finalise` deletes the old copies.
   Until then the import can be repeated.
6. Move `bmc_key_v1.pem` off the host. Destroy it when the last backup from
   before step 5 has expired (`BACKUP_KEEP_DAYS`).
