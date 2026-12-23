# ADR-0018: Credential vault for BMC passwords

- Status: Accepted (deviation)
- Date: 2026-12-23
- Supersedes: the storage and key placement of BMC credentials in
  ADR-0004, decision 3 of ADR-0007, and the TLS part of decision 9 in ADR-0013.
  MFA seeds stay as they are.

## Context

The API seals BMC passwords with a public key and the collector opens them
(ADR-0004). Three weaknesses remain:

- The private key sits in the collector, the process that talks to the BMCs.
- The ciphertext sits in the main database, next to the address it is sent to.
  Whoever can write that database can point a password at another host.
- The collector keeps each password in memory for as long as its cached
  connection lives, not only during login.

The owner wants a separate vault container, a page to manage iDRAC credentials
by label (such as `DL-RW121`), and each credential usable on one server only.

## Options

1. Keep ADR-0004 and add labels only. Cheapest; the weaknesses stay.
2. A vault service that releases a password to the collector for a login.
   The vault has no route to the BMCs.
3. A vault that logs in to the BMC itself and hands out session tokens. The
   password never leaves it, but it must reach and parse BMC responses.
4. OpenBao or HashiCorp Vault. Mature, but adds unsealing, policies and
   upgrades for one operator, and does not know our one-server rule.

## Decision

Option 2, chosen by the owner. It is a new role, `dcim vault`, in the existing
binary, reusing the tested `secrets` package.

### 1. Containers and networks

- `vault` holds the private key. `vault-db` is its own PostgreSQL with its own
  volume. `vault-backup` backs it up. None publishes a port.
- Three internal networks: `vault-app` (API, vault), `vault-collector`
  (collector, vault), `vault-data` (vault, vault-db, vault-backup). Caddy,
  worker and the main database join none of them.
- Only Caddy publishes a port. Production requires `ALLOWED_CLIENT_CIDRS`;
  Caddy refuses other source addresses and does not start without the setting.
  The host firewall is the first barrier. Docker's published ports can bypass
  ufw, so the runbook uses the `DOCKER-USER` chain, and the production test
  must prove that Caddy sees the real client address.

### 2. Who may do what

Mutual TLS 1.3 with a private CA, one listener and one client certificate per
caller. The CA key is not mounted in any container.

| Caller | May | May not |
|---|---|---|
| API | store, replace, bind, retire, list metadata, read the access log | read a password (no such endpoint exists) |
| Collector | request one credential by ID for a test or poll | list, store, change |

The API seals the password with the vault's public key, read from a file, so
the vault connection never carries it in plaintext from the API.

### 3. A credential is fixed to one address

- A credential holds: random UUID, label, site, host, port, TLS trust (CA or
  pin), username and password. The ID is never derived from the password.
- The label is unique ignoring case among credentials that are not retired. The form warns against putting an address
  or password hint in it.
- Nobody chooses the site (owner's request, 2026-12-23; a site belongs to a
  device). The server takes it from the address: the site whose approved
  network contains it, the narrowest network first, among the sites where the
  caller holds `credentials.manage`. It stays stored, because it decides who
  may see and use the credential. An address in no approved network, or in
  equally narrow networks of two sites, is refused; the second case is
  registered from the device, whose site is known.
- Host, port, TLS trust and username are authenticated with the ciphertext
  (binding format `v2`). Changing any of them needs the password again,
  including TLS trust, which ADR-0013 allowed without it.
- The collector sends the login only when the address and TLS trust from the
  vault equal those it connected with. Otherwise it stops with
  `target_mismatch` and raises an alert. The
  approved management networks are still checked when dialling.

### 4. One credential, one server

- States: Available, In use, Retired.
- Binding is to the device ID, enforced by the vault database and by a unique
  index over live endpoints in the main database. The page shows device name and
  serial number, or "—" when there is no serial.
- The device form offers only Available credentials of the same site. Choosing
  one is optional and registers the BMC with the credential's address.
- A wrong choice can be undone until the password is first released. After
  that the credential never moves to another device.
- Removing the BMC or decommissioning the device retires the credential. The
  vault erases its wrapped key and ciphertext; backups keep them until expiry.
- The vault is the last step inside the main database's transaction. If the
  commit then fails, the vault step is taken back. Every step is idempotent,
  and a check each minute reports differences that stay.

### 5. Release to the collector

- Released only when the credential is In use. The vault cannot verify that a
  job is genuine: it trusts the collector's certificate, within limits.
- The collector clears the password after login and keeps only the session
  token. A new login asks the vault again.
- Provisional limits: 12 releases per credential per hour, and four times the
  number of In use credentials per hour in total, at least 40. Exceeding one refuses and alerts.
- Every release and refusal is written to an append-only log before the
  password is sent. If the log cannot be written, nothing is released.

### 6. Keys, certificates and backup

- The vault accepts a current and a previous private key. `dcim vault rewrap`
  moves every credential to the new key without retyping passwords.
- Certificates last one year, with an alert 30 days before expiry. Both old and
  new certificates work during replacement.
- `vault-backup` uses the ADR-0013 method (encrypted to an offline recovery
  key). Keys are never in it. The restore drill must open every credential.

### 7. When the vault is down

- Existing BMC sessions continue. New logins wait with `vault_unavailable`,
  which raises an alert and is not counted as a wrong password.
- The credential page shows an error state. There is no fallback path.

### 8. Moving existing credentials

- `dcim vault import` runs once with the collector stopped. It opens each old
  envelope, reseals it for the vault, reads it back and compares. The label is
  the device name plus `-idrac`, editable later.
- Old rows stay until the operator runs a separate finalise step, so the change
  can be undone. The old key is destroyed only after the last database backup
  containing old envelopes has expired.
- The canary is not touched until the owner asks for its upgrade.

## Acceptance

Automated tests must show that:

1. The API certificate cannot obtain a password by any route.
2. The collector certificate cannot list or change credentials, and is refused
   and logged above its limits.
3. An unknown, expired or wrong-role certificate is refused.
4. A changed row (address, username, ID, version, ciphertext) does not open, and
   a changed address in the main database sends no login anywhere.
5. Two devices cannot obtain the same credential, also under concurrent
   requests, and a retired credential cannot be used.
6. Key rotation, import, restore and a vault outage behave as described.

Plus the usual unit, integration, web and e2e suites, and a check of logs for
passwords. An independent penetration test is advised before wide use.

## Consequences

- A compromised API cannot read stored passwords or redirect them. It can see
  one being typed, and can retire credentials.
- A compromised collector can ask for each password in use at least once within
  the limits, because a normal restart does the same. The log shows it; the
  limits do not prevent it. BMC accounts should therefore be read-only.
- Root on the host still reaches everything. Reducing that needs a separate
  host or an HSM/KMS, which is out of scope.
- Three more containers, a second database to back up, and certificates to
  renew. A renewed iDRAC certificate with a new key needs the password again
  in pin mode.
