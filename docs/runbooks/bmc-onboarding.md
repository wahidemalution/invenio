# Runbook: BMC onboarding, invalid credential, changed certificate

Covers M4 (ADR-0007). Screenshots were taken from the e2e stack with synthetic
BMCs on `192.0.2.0/24`; no real BMC was contacted.

Never paste real BMC passwords or CSV files with passwords into chat, tickets
or screenshots. Every BMC has its own credential. Do not reuse one password
for several BMCs, and do not guess passwords.

## Who can do what

| Action | Permission |
|---|---|
| See endpoints, status and test results of a site | `inventory.read` for that site |
| Approve networks, enrol, edit, replace credentials, test, review, monitoring, CSV import | `credentials.manage` for that site (role `security_admin`) |

Users without access to a site get `404` for its endpoints. Passwords are
never returned by the API, not even to `security_admin`.

## 1. Approve the management network

Settings → **Collector & Kredensial** → **Tambah jaringan**. Enter the BMC
network (for example `10.20.30.0/24`) and the HTTPS port (default 443).

- IPv4 networks must be `/8` or narrower; IPv6 `/32` or narrower.
- Loopback, link-local, multicast, unspecified and broadcast addresses are always refused.
- The collector contacts only enrolled addresses inside approved networks. It never scans.

## 2. Get the TLS trust anchor

Choose one per BMC:

- **Pin (recommended for self-signed BMC certificates):** SHA-256 of the
  certificate's public key (SPKI), 64 hex digits; colons are accepted. Read it
  on a trusted path, for example from the BMC's own console:

  ```sh
  openssl x509 -in bmc.crt -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256
  ```

  `scripts/canary.sh pin bmc.crt` does the same for PEM and DER files. The
  "SHA-256 fingerprint" a browser shows is of the whole certificate, not of
  the key, and does not work here.

- **CA:** the issuing CA in PEM. The certificate must contain the BMC's IP
  address, or enter the server name the certificate carries.

There is no "skip verification" option and no trust-on-first-use.

## 3. Enrol one BMC

Device → tab **BMC** → **Daftarkan BMC**. Enter the IP, port, pin or CA,
username and the BMC's own password, then **Daftarkan dan uji**.

![Enrol dialog](img/m4-enrol-dialog.png)

The collector runs a test within seconds. The tab refreshes every 2 seconds
while the test runs.

| Status | Meaning | Next step |
|---|---|---|
| Menunggu uji / Sedang diuji | Test queued or running | Wait |
| Siap | Reached, authenticated, one system whose serial or service tag matches inventory | Turn on **Pemantauan aktif** |
| Perlu tinjauan | Identity did not match on its own (serial differs, inventory has no serial, or several systems) | **Tinjau identitas** |
| Gagal | See the message under the facts | Sections 5 and 6 below |

![BMC ready](img/m4-bmc-ready.png)

Monitoring can be enabled only when the status is **Siap**. Any change of
address, TLS trust or credential sets the status back to **Menunggu uji**,
turns monitoring off and queues a new test.

## 4. Review identity

**Tinjau identitas** shows the inventory serial next to the serial and
service tag the BMC reports. Pick the system that is this device, then:

- **Inventaris benar:** keep the inventory serial (only offered when one exists).
- **Pakai identitas dari BMC:** replace the device serial with the BMC's service tag (or serial) and mark it verified.

![Review dialog](img/m4-review-dialog.png)

If another device already holds that verified serial, the review is refused
(`serial_in_use`): resolve the duplicate in inventory first.

## 5. Credential invalid (Autentikasi gagal)

Symptom: status **Gagal**, connectivity **Autentikasi gagal**, message
"Username atau password BMC ditolak".

1. The collector made exactly one login attempt. It does not retry, so the BMC account is not locked out by the DCIM.
2. Check the account on the BMC itself (enabled, Redfish/login privilege, not locked).
3. **Ganti kredensial** → enter the username and the correct password → **Simpan dan uji ulang**. The credential version increases; the old envelope is superseded.
4. If the status is **Gagal** with "Akun BMC tidak punya izin membaca Redfish", give the account a read-only operator role on the BMC.

"Kredensial tersimpan tidak dapat dibuka" means the envelope could not be
decrypted (wrong collector key or tampering). No request was sent to the BMC.
Check that the collector has the right `BMC_PRIVATE_KEY_FILE`, then re-enter
the credential.

## 6. TLS certificate changed (TLS gagal)

Symptom: connectivity **TLS gagal**, for example "sidik jari sertifikat tidak
cocok dengan yang terdaftar". Monitoring was turned off automatically.

1. Treat it as a possible interception until proven otherwise. Do not just copy the new pin from the failing connection.
2. Confirm on a trusted path that the BMC certificate was replaced on purpose (firmware update, certificate renewal, board swap).
3. **Ubah alamat atau TLS** → **Ganti kepercayaan TLS** → enter the new pin or CA → save. A new test runs; review identity again if asked, then re-enable monitoring.

Other reasons: `unknown_authority` (CA does not match), `hostname_mismatch`
(set the server name), `expired` (renew the BMC certificate).

## 7. Bulk import from CSV

Settings → **Collector & Kredensial** → **Impor BMC dari CSV**.

```csv
asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password,pin_sha256
ASSET-001,LAB,R01,server-01,192.0.2.11,443,dcim-monitor,FAKE_PASSWORD_1,<64 hex digits>
```

- At most 10 MB and 5,000 rows. The file is read in memory and never stored.
- `pin_sha256` is required per row in pin mode; in CA mode one CA applies to all rows.
- Each row must match exactly one device of the chosen site by asset tag and/or hostname.
- **Periksa berkas** creates nothing. Accepted passwords are encrypted at once and held for one hour.
- **Buat N endpoint dan uji** creates endpoints for accepted rows only. A row that no longer fits is reported and does not undo the others.
- **Batalkan impor**, or leaving the preview for more than one hour, revokes the held credentials.
- Importing the same file again marks existing endpoints **Sudah terdaftar** and creates no duplicates.

![Import preview](img/m4-import-preview.png)

Connection results (TLS gagal, Autentikasi gagal, Tidak terjangkau) appear on
each endpoint after its test, in the endpoint list:

![Collector and credentials page](img/m4-collectors.png)

## 8. Remove a BMC

Device → tab **BMC** → **Hapus BMC**. The endpoint is archived, queued tests
are cancelled and the credential is revoked. A device with an active BMC
cannot be archived (`device_has_bmc`); remove the BMC first.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `COLLECTOR_ONBOARDING_WORKERS` | `4` | Concurrent BMC tests (1 to 50) |

Timeouts per request: connect 3 s, TLS 5 s, request 10 s; whole test 45 s;
responses larger than 8 MiB are refused.
