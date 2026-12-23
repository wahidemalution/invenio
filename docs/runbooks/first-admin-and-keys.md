# Runbook: first administrator and key files

## Create the first administrator

Works only while the `users` table is empty. The password is read from stdin,
so it does not appear in `ps` output or shell history.

```sh
docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username admin -display "Nama Admin"
# type the initial password (12+ characters), press Enter
```

The account gets the `security_admin` role globally and must change its
password at first login. A second run answers
`bootstrap refused: users already exist`.

`security_admin` manages users, roles and audit. It does not include
`inventory.write`; grant `inventory_admin` from **Pengaturan → Pengguna** when
the same person also edits inventory.

## Locked out

- Wrong passwords: after 5 failures the account is locked for 1 minute,
  doubling per further failure up to 1 hour. Wait, or ask another security
  admin to set a temporary password (this also clears every session).
- Lost authenticator: sign in with one of the 10 recovery codes.
- Last security admin lost access: there is no backdoor. Restore from backup,
  or insert a grant with the migrator role and record the action in the
  incident log.

## Key files (ADR-0004, ADR-0018)

`scripts/bootstrap.sh` creates them once in `.secrets/`:

| File | Used by | Loss means |
|---|---|---|
| `vault_key.pem` | vault only | stored BMC passwords cannot be decrypted; enter them again |
| `vault_key.pub.pem` | API | regenerate from the private key: `openssl pkey -in vault_key.pem -pubout` |
| `vault-ca/ca.key`, `vault_ca.pem`, `vault_{server,api_client,collector_client}.*` | see [credential vault](credential-vault.md#certificates) | create new ones with `scripts/vault-certs.sh` |
| `mfa_kek_v1` | API only | every user must enrol TOTP again |

Back up these files **separately** from database backups, to a location with
different access control. A database backup alone cannot decrypt anything.

Never copy `vault_key.pem` to another container or to a laptop.

## Restore check

`scripts/restore-drill.sh` restores both backups and opens every secret with
the key files. Run it after any key change.
