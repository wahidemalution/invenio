# ADR-0007: M4 Redfish onboarding scope, trust policy and onboarding jobs

Status: Accepted (deviation from plan sections 7.2, 8.1 and 8.4 wording, written before implementation)

## Context

Plan sections 7.2 and 8 describe BMC onboarding and a Redfish collector. M4
(W14 to W18) delivers enrolment, transport, sessions, discovery and adapters;
durable polling, snapshots and alerts are M5. Several choices are left open
by the plan, and ADR-0004 already fixed that the API can encrypt BMC
credentials but never decrypt them. The API therefore cannot test a
connection itself. These choices decide where security bugs can hide, so
they are fixed here.

## Options considered

- **Who talks to the BMC during onboarding.** (a) The API decrypts and calls
  the BMC: impossible without breaking ADR-0004. (b) The collector runs
  onboarding jobs from a database queue: keeps the key boundary and matches
  plan 8.4. Chosen: (b).
- **Queue.** (a) Wait for M5's durable job engine (W19). (b) A small
  `bmc_jobs` table for onboarding only, with the same claim and lease rules
  W19 will use. Chosen: (b); M5 generalises it instead of replacing it.
- **Target hosts.** (a) IP or DNS name. (b) IP literal only. DNS needs
  per-resolution scope validation and connection pinning (plan 8.1). Chosen:
  (b) for the MVP; DNS can be added behind the same dialer later.
- **TLS trust.** (a) Show the certificate seen during a test and let the
  operator accept it. That is trust on first use with one extra click, which
  plan 8.1 forbids. (b) The operator supplies a CA bundle or an SPKI SHA-256
  pin obtained out of band. Chosen: (b).

## Decisions

1. **Management scope (W14).** A table `management_cidrs (site_id, cidr,
   port)` is the egress allowlist. An endpoint can be created only if its IP
   lies inside an approved CIDR of the device's site and its port matches.
   The collector checks again at dial time against the connected address,
   so a later CIDR removal stops traffic. Loopback, link-local, multicast,
   unspecified and IPv4-mapped forms are refused even if a CIDR covers them.
   Only `credentials.manage` holders (globally, or for that site) manage
   CIDRs. An IPAM prefix never opens a network by itself (ADR-0006 rule 10).
2. **Endpoint.** `bmc_endpoints`: one per device (unique while not
   archived), unique `(host, port)` among non-archived rows. Host is an IP
   literal; scheme is always HTTPS. TLS mode `ca` (PEM bundle, optional
   `tls_server_name`, hostname verified) or `pin` (SPKI SHA-256 of the leaf,
   hostname not verified). Changing host, port, TLS settings or credential
   resets the endpoint to `pending` and turns monitoring off.
3. **Credentials (W15).** Each endpoint binds its own `bmc_monitor`
   credential. The password is sealed by the API with the HPKE public key
   (ADR-0004); the username is stored in plaintext in `bmc_credentials`
   (metadata: username, purpose, version, created_by, last_validated_at,
   last_result). Replacement creates a new envelope version, supersedes the
   old one and resets the endpoint. No reveal and no export. A control
   credential (`bmc_control`) is out of scope until M7.
4. **Onboarding jobs.** `bmc_jobs (kind = test)`: claim with `FOR UPDATE SKIP
   LOCKED`, lease owner, lease expiry and a fencing token. A job writes its
   result only if its token still matches. At most one queued or running job
   per endpoint (partial unique index); a second request returns the
   existing job. GET-only jobs whose lease expired are re-queued at most
   once. Results are a sanitised JSON document (classified errors, no raw
   payload, no token, no password).
5. **Endpoint states.** `pending` (never tested or reset), `testing`,
   `failed` (connectivity, TLS, auth or protocol error), `needs_review`
   (reachable but identity or system mapping needs an operator), `ready`
   (identity confirmed). `monitoring_enabled` is a separate flag allowed
   only in `ready`. Connectivity follows plan 8.5: `reachable`,
   `unreachable`, `auth_failed`, `tls_failed`, `unknown`.
6. **Identity rule.** The collector compares the discovered service tag (Dell
   `SKU`) and `SerialNumber` with the device's `serial_number`. Equal
   (case-insensitive, trimmed) and the device has exactly one candidate
   system: `ready`. Different serial, missing inventory serial, or more than
   one system: `needs_review`. The operator resolves by choosing the system
   (multi-system) and either confirming the inventory serial or copying the
   discovered serial into the device (sets `serial_verified`). A resolution
   is bound to the test result it reviewed; a newer test invalidates it.
   Duplicate serial or IP across devices is a review conflict, never a merge.
7. **Transport and sessions (W16)** follow plan 8.1 and 8.3 with the starting
   values there (connect 3 s, TLS 5 s, GET 10 s, group 90 s, 8 MiB body,
   1 concurrent request per BMC, no redirects, no ambient proxy, no HTTP).
   Resource links must be same-origin relative paths under `/redfish/v1`.
   Sessions use `SessionService`; Basic auth is not implemented in M4. A
   401 on a safe GET re-logs in once; a second 401 or a 403 ends the job as
   `auth_failed` and the endpoint is not retried automatically.
8. **Adapters (W17, W18).** A generic adapter follows links only. A Dell
   adapter adds service tag mapping and recognises iDRAC 8 (legacy `Power`,
   `Thermal`) and iDRAC 9 (`PowerSubsystem`, `ThermalSubsystem`) layouts.
   Selection is by `Oem` and `Vendor` fields, never by a hardcoded system ID.
   Capabilities are recorded per group as `supported`, `unsupported`,
   `unknown` or `permission_denied`. Fixtures are synthetic.
9. **Bulk CSV (W15).** Upload is parsed in memory (10 MB, 5,000 rows,
   streaming). Each password is sealed immediately into an envelope with
   status `staged`; staging rows keep only the envelope ID. Preview shows a
   per-row outcome from the plan list. Commit creates endpoints for
   accepted rows only and activates their envelopes; one bad row does not
   undo others. Cancel or expiry (1 hour) revokes staged envelopes. Live
   tests are queued only after commit.
10. **Mock BMC for tests.** `backend/cmd/mockbmc` (a separate binary, test
    image only, never in the production image) serves fixture trees over
    TLS with its own per-BMC credentials. The e2e stack attaches it to a
    Docker network with subnet `192.0.2.0/24` (documentation range), so the
    collector reaches mock BMCs at `192.0.2.11` to `192.0.2.13`.
11. **Not in M4.** Baseline poll after activation, schedules, snapshots,
    backoff and circuit breakers (M5); control credentials (M7); auto
    discovery of networks; DNS targets; real hardware (T61 needs written
    authorisation).

## Consequences

- The API never holds a BMC token or a decryptable password. A compromised
  API can enqueue tests against approved CIDRs only.
- Operators must obtain a CA or pin out of band. That is slower to onboard
  iDRACs with self-signed certificates, but no certificate is trusted
  silently.
- IP-only targets keep the dialer simple; sites that manage BMCs by DNS name
  must enter the IP until DNS support is added.
- `bmc_jobs` is narrower than W19. M5 must keep its claim, lease and fencing
  semantics when generalising it.
