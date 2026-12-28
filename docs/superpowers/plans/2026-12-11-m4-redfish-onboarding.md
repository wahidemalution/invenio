# M4 Redfish Onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An operator can enrol a BMC for a device (approved CIDR, TLS trust, unique credential), test it asynchronously through the collector against mock Redfish servers, resolve identity mismatches, and enable monitoring; plus bulk CSV preview and commit.

**Architecture:** The API validates and stores endpoints, seals passwords with the HPKE public key, and enqueues `bmc_jobs`. The collector (only holder of the private key) claims jobs, opens the credential, talks Redfish through a scope-checked TLS transport and a session manager, runs discovery through an adapter, and writes a sanitised result. The UI polls the job.

**Tech Stack:** Go 1.x stdlib `net/http`, `crypto/tls`, `crypto/hpke`; pgx + sqlc + Goose; React + TypeScript + Vitest + Playwright (existing).

**Spec:** `DCIM-IPAM-Greenfield-Implementation-Plan.md` sections 7, 8.1 to 8.3, 8.5, 15 (M4 row), 16 (T14 to T23); decisions in `docs/adr/0007-m4-redfish-onboarding-scope.md` and `docs/adr/0004-hpke-envelope-for-bmc-credentials.md`.

## Global Constraints

- Mock Redfish and documentation addresses only (`192.0.2.0/24`, `2001:db8::/32`); passwords like `FAKE_PASSWORD_1`. No real BMC, no network scan.
- Every BMC has its own credential. No shared password, no guessing; unknown password is `credential_required`.
- No plaintext password or token in DB, API responses, logs, audit or job results (T16).
- Decryption failure fails closed (T17). TLS never weakened; no HTTP downgrade; no redirect following; no ambient proxy.
- Missing data is `null`, never `0`. Connectivity, identity and monitoring are separate axes.
- Timeouts: connect 3 s, TLS 5 s, GET 10 s, job deadline 90 s; body max 8 MiB; 1 concurrent request per BMC.
- CSV: max 10 MB, 5,000 rows; staging expiry 1 hour.
- UI text Indonesian; API error codes English identifiers; mockup components and theme; status as colour plus text.
- Test containers capped at 2 CPU / 2 GB; Go tests `GOMAXPROCS=2 go test -p 2`.
- OpenAPI first: update `api/openapi.yaml`, then `make generate` (or `scripts/go.sh` equivalent) before handlers or frontend.
- Compose projects only `invenio-dcim`, `invenio-dcim-test`, `invenio-dcim-e2e`.

## Review Focus

1. **Certificate rotated on a BMC after enrolment** (pin no longer matches): job ends `tls_failed` with reason `pin_mismatch`, endpoint `failed`, monitoring turned off; never silently re-pinned. Test in Task 2 (`TestPinMismatchFailsClosed`) and Task 6 (`TestPinChangeDisablesMonitoring`).
2. **Malicious Redfish link** (`@odata.id` absolute to another host, `//evil`, `/redfish/v1/../../x`, `%2e%2e`, userinfo): refused before any request; token never sent elsewhere. Task 2 `TestLinkValidation` table.
3. **Operator edits host or credential while a test runs**: the stale job's result is discarded by the fencing token; endpoint shows the new `pending` state. Task 6 `TestStaleJobResultDiscarded`.
4. **Same CSV uploaded twice, or row for a device that already has an endpoint**: row outcome `already_imported`, no second endpoint, staged envelope revoked. Task 7 `TestReimportNoDuplicate`.
5. **Site-scoped user and another site's endpoint, job or CIDR**: 404, no metadata leak, cannot enqueue a test. Task 5 `TestSiteIsolationBMC`.

---

## File Structure

| Path | Responsibility |
|---|---|
| `backend/migrations/00007_bmc_onboarding.sql` | tables, constraints, RLS, grants, envelope status `staged` |
| `backend/queries/bmc.sql` → `internal/store/bmc.sql.gen.go` | sqlc queries |
| `backend/internal/redfish/scope.go` | target and link validation |
| `backend/internal/redfish/transport.go` | dialer, TLS verifier, client, body cap |
| `backend/internal/redfish/session.go` | session manager |
| `backend/internal/redfish/client.go` | typed GET helper, error classification |
| `backend/internal/redfish/discover.go`, `adapter*.go` | discovery, generic and Dell adapters |
| `backend/internal/redfish/mock/` | fixture-backed TLS mock server (tests and mockbmc) |
| `backend/testdata/redfish/{generic,dell-idrac8,dell-idrac9,multi-system}/` | synthetic fixture trees |
| `backend/cmd/mockbmc/main.go` | standalone mock for e2e |
| `backend/internal/bmc/` | API domain service: CIDRs, endpoints, credentials, jobs, review, import |
| `backend/internal/collector/` | job claim loop, runner, result writer |
| `backend/internal/httpapi/bmc_handlers.go`, `bmc_import_handlers.go` | HTTP |
| `frontend/src/features/bmc/` | CIDR settings, device BMC tab, import page |
| `compose.yaml` (e2e overlay or profile), `scripts/test-e2e.sh`, `frontend/e2e/bmc.spec.ts` | e2e with mock BMCs |

---

### Task 1: Schema, queries and ADR acceptance (W14, W15 data)

**Files:**
- Create: `backend/migrations/00007_bmc_onboarding.sql`, `backend/queries/bmc.sql`
- Modify: `docs/adr/README.md` (add 0007), `docs/adr/0007-...md` (Status Accepted)
- Test: `backend/internal/store/bmc_integration_test.go`

**Interfaces:**
- Produces tables:
  - `management_cidrs(id, site_id NOT NULL, cidr cidr, port int DEFAULT 443 CHECK 1..65535, description, created_by, created_at)`; unique `(site_id, cidr, port)`.
  - `bmc_credentials(secret_id uuid PK, purpose CHECK 'bmc_monitor', username text 1..128, current_version int, site_id, created_by, created_at, last_validated_at, last_result text NULL)`.
  - `bmc_endpoints(id, device_id, site_id, host inet CHECK host-only, port, tls_mode CHECK ('ca','pin'), tls_ca_pem text NULL, tls_server_name text NULL, tls_pin_sha256 bytea NULL CHECK length 32, credential_id → bmc_credentials, status CHECK ('pending','testing','failed','needs_review','ready'), monitoring_enabled bool DEFAULT false CHECK (NOT monitoring_enabled OR status='ready'), connectivity text NULL, identity jsonb NULL, capabilities jsonb NULL, system_uri text NULL, last_job_id uuid NULL, reviewed_job_id uuid NULL, archived_at, row_version, created_at, updated_at)`; CHECK `(tls_mode='ca') = (tls_ca_pem IS NOT NULL)` and `(tls_mode='pin') = (tls_pin_sha256 IS NOT NULL)`; composite FK `(device_id, site_id) → devices(id, site_id)`; unique `device_id` and `(host, port)` where `archived_at IS NULL`.
  - `bmc_jobs(id, endpoint_id, site_id, kind CHECK ('test'), status CHECK ('queued','running','succeeded','failed','canceled'), fence bigint, lease_owner text, lease_expires_at, attempts int, endpoint_row_version int, credential_version int, result jsonb, requested_by, created_at, started_at, finished_at)`; partial unique `(endpoint_id) WHERE status IN ('queued','running')`.
  - `bmc_import_batches(id, site_id, created_by, status CHECK ('preview','committed','canceled','expired'), expires_at, created_at)`, `bmc_import_rows(batch_id, row_no, asset_tag, hostname, bmc_ip inet NULL, bmc_port, username, secret_id NULL, device_id NULL, outcome text, message_code text)`.
  - `secret_envelopes.status` allows `staged`.
- Grants: `dcim_api` CRUD on all new tables except `bmc_jobs` UPDATE of `status='canceled'` only via column grant; `dcim_collector` SELECT on endpoints, credentials, cidrs, devices(id, serial_number, asset_tag, site_id); UPDATE on `bmc_jobs`, `bmc_endpoints` (status, connectivity, identity, capabilities, system_uri, updated_at), `bmc_credentials(last_validated_at, last_result)`; INSERT audit. Collector RLS on `secret_envelopes` excludes `staged` and `revoked`.

- [ ] **Step 1:** Write `TestBMCSchemaConstraints` (table-driven, as superuser-free `dcim_api` pool): second non-archived endpoint for same device → unique violation; same host:port → unique violation; `monitoring_enabled=true` with status `pending` → check violation; `tls_mode='pin'` without pin → check violation; `host='192.0.2.0/24'` → check violation; second queued job same endpoint → unique violation; collector cannot `SELECT` a `staged` envelope (0 rows).
- [ ] **Step 2:** Run `scripts/test.sh go-integration` → FAIL (tables missing).
- [ ] **Step 3:** Write migration and queries; `make generate`.
- [ ] **Step 4:** Run `scripts/test.sh go-integration` and `go-unit` (`sqlc diff` clean) → PASS. Also test migration from 00006 with existing data.
- [ ] **Step 5:** Commit `M4: BMC onboarding schema (W14, W15)`.

### Task 2: Scope-checked TLS transport (W16, T19, T20)

**Files:** Create `backend/internal/redfish/scope.go`, `transport.go`; Test `scope_test.go`, `transport_test.go`.

**Interfaces:**
- `type Target struct { Addr netip.AddrPort; TLS TrustConfig }`
- `type TrustConfig struct { Mode string /* "ca"|"pin" */; CAPEM []byte; ServerName string; PinSHA256 [32]byte }`
- `type Scope interface { Allows(ap netip.AddrPort) bool }` and `func StaticScope(prefixes []netip.Prefix, port uint16) Scope`
- `func ValidateTarget(ap netip.AddrPort, s Scope) error` → `ErrOutOfScope`, `ErrForbiddenAddress`
- `func NewTransport(t Target, s Scope, opt TransportOptions) (*http.Client, error)`; `TransportOptions{ConnectTimeout, TLSTimeout, RequestTimeout time.Duration; MaxBody int64}` with defaults 3 s / 5 s / 10 s / 8 MiB.
- `func ResolveLink(base *url.URL, ref string) (*url.URL, error)` → `ErrBadLink`
- `type TLSError struct{ Reason string }` with reasons `unknown_authority`, `hostname_mismatch`, `expired`, `pin_mismatch`, `handshake`.

- [ ] **Step 1:** Tests: `TestValidateTarget` table (in-scope ok; out-of-scope; 127.0.0.1, ::1, 169.254.169.254, fe80::1, 224.0.0.1, 0.0.0.0, `::ffff:192.0.2.11` all refused even if a covering prefix exists; wrong port refused). `TestLinkValidation` table: `/redfish/v1/Systems/1` ok; `Systems/1` relative ok; `https://192.0.2.11/redfish/v1/x` refused (absolute), `//evil/x`, `/redfish/v1/../../etc`, `/redfish/v1/%2e%2e/x`, `/other/x`, `https://u:p@h/` refused. `TestPinMismatchFailsClosed`, `TestUnknownCAFails`, `TestCAWithServerNameOK` (httptest TLS servers with generated CA). `TestNoRedirectFollowed` (302 → error, Location never requested). `TestBodyCap` (9 MiB → `ErrBodyTooLarge`). `TestProxyEnvIgnored` (`HTTPS_PROXY` set, request still direct). `TestDialRechecksScope` (scope that rejects → no TCP connect; count accepts on listener = 0).
- [ ] **Step 2:** Run `scripts/test.sh go-unit` → FAIL.
- [ ] **Step 3:** Implement. Dialer `Control` hook re-validates the connected address. `tls.Config{MinVersion: TLS12}`; pin mode uses `InsecureSkipVerify` *only* paired with `VerifyConnection` checking SPKI hash of leaf (document in code why). `CheckRedirect` returns `http.ErrUseLastResponse`-style error. `Proxy: nil`. `MaxConnsPerHost: 1`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `M4: scope-checked Redfish TLS transport (W16)`.

### Task 3: Synthetic fixtures and mock server (W18 fixtures)

**Files:** Create `backend/testdata/redfish/{generic,dell-idrac8,dell-idrac9,multi-system}/**.json`, `backend/internal/redfish/mock/mock.go`, `mock_test.go`, `backend/cmd/mockbmc/main.go`.

**Interfaces:**
- `func mock.New(t testing.TB, fixture string, creds mock.Creds) *mock.Server` (httptest TLS, own CA) and `func mock.NewHandler(fsys fs.FS, fixture string, creds Creds) http.Handler` for the binary.
- `type Creds struct{ Username, Password string }`; `Server{URL, Addr netip.AddrPort, CAPEM []byte, PinSHA256 [32]byte, Requests() []string, Logins() int, ExpireSessions()}`.
- Fixture rules: Systems IDs differ per fixture (`1`, `System.Embedded.1`, `sys-a`/`sys-b`); serials `SYNTH-0001`..; Dell `SKU` holds service tag `SYNTH7A`; every file has `"_fixture": "synthetic"`.
- mockbmc flags: `-listen`, `-fixture`, `-username`, `-password-file`, `-cert-dir` (writes CA and pin for e2e).

- [ ] **Step 1:** `TestMockRequiresSession` (GET `/redfish/v1/Systems` without token → 401; service root without auth → 200), `TestMockLogin` (POST SessionService/Sessions with creds → 201, `X-Auth-Token`, `Location`), `TestMockWrongPassword` (401), `TestMockDeleteSession`.
- [ ] **Step 2-4:** Run fail, implement, run pass.
- [ ] **Step 5:** Commit `M4: synthetic Redfish fixtures and mock BMC (W18)`.

### Task 4: Session manager and discovery with adapters (W16, W17, W18; T15, T21, T22, T23)

**Files:** Create `backend/internal/redfish/session.go`, `client.go`, `discover.go`, `adapter.go`, `adapter_dell.go`; tests alongside.

**Interfaces:**
- `type Credential struct{ Username string; Password []byte; Version int32 }`
- `func NewSessions() *Sessions`; `(*Sessions).Client(ctx, key SessionKey, hc *http.Client, base *url.URL, cred Credential) *Client`; `SessionKey{EndpointID uuid.UUID; Purpose string; CredVersion int32}`; `(*Sessions).Close(ctx, key)`.
- `(*Client).Get(ctx, path string, v any) error` — re-login once on 401; returns `ErrAuthFailed` (second 401), `ErrPermissionDenied` (403), `ErrNotFound`, `*TLSError`, `ErrUnreachable`, `ErrProtocol`.
- `type Adapter interface{ Name() string; Discover(ctx, c *Client) (*Discovery, error) }`; `func SelectAdapter(root ServiceRoot) Adapter`.
- `type Discovery struct{ Adapter, RedfishVersion string; Vendor, Model, Firmware *string; Systems []SystemIdentity; ChassisURIs, ManagerURIs []string; Capabilities map[string]Capability /* host,cpu,memory,storage,network,psu,thermal,logs,firmware,actions */; Partial []PartialError }`; `SystemIdentity{URI string; Serial, ServiceTag, UUID, Model *string; PowerState *string}`; `Capability` one of `supported|unsupported|unknown|permission_denied`.

- [ ] **Step 1:** Tests: `TestSingleflightLogin` (20 goroutines, one login on mock), `TestExpiredSessionRefreshOnce` (T21: `ExpireSessions()`, 10 concurrent GETs → exactly 2 logins total, all succeed, token never in error strings), `TestWrongPasswordNoStorm` (T15: one login attempt, then `ErrAuthFailed`, no further logins for that key), `TestDiscoverFixtures` table over 4 fixtures: generic → adapter `generic`, one system `/redfish/v1/Systems/1`; idrac8 → `dell`, service tag `SYNTH7A`, `psu` supported via legacy Power, `thermal` via legacy Thermal; idrac9 → `PowerSubsystem`/`ThermalSubsystem`; multi-system → 2 systems. `TestNoHardcodedSystemID` (rename `System.Embedded.1` in a copied fixture → discovery still finds it). `TestUnsupportedIsNotFailure` (fixture without LogServices → `logs: unsupported`, Discover returns no error). `TestPermissionDenied` (mock returns 403 for one collection → `permission_denied`, partial recorded).
- [ ] **Step 2-4:** Fail, implement, pass. Logout on `Close` via DELETE of the stored session Location (validated with `ResolveLink`).
- [ ] **Step 5:** Commit `M4: Redfish sessions, discovery, generic and Dell adapters (W16-W18)`.

### Task 5: BMC API: CIDRs, endpoints, credentials, test jobs, review (W14, W15; T14, T16)

**Files:** Modify `api/openapi.yaml`; create `backend/internal/bmc/service.go`, `errors.go`, `backend/internal/httpapi/bmc_handlers.go`; modify `router.go`, `cmd/dcim/main.go` (pass HPKE encrypt-only wrapper to API deps); test `backend/internal/httpapi/bmc_integration_test.go`.

**Interfaces (endpoints, all under `/api/v1`, permission `credentials.manage` for writes, `inventory.read` for reads, site-scoped):**
- `GET/POST /bmc/management-cidrs`, `DELETE /bmc/management-cidrs/{id}`
- `POST /devices/{id}/bmc` body `{host, port, tls:{mode, ca_pem?, server_name?, pin_sha256_hex?}, credential:{username, password}}` → 201 endpoint
- `GET /devices/{id}/bmc`, `PATCH /bmc/endpoints/{id}` (host/port/tls, `If-Match` row_version), `PUT /bmc/endpoints/{id}/credential`, `DELETE /bmc/endpoints/{id}` (archive)
- `POST /bmc/endpoints/{id}/test` → 202 job (existing active job returned with 200), `GET /bmc/jobs/{id}`
- `POST /bmc/endpoints/{id}/review` body `{job_id, system_uri, serial_action: "confirm_inventory"|"adopt_discovered"}` → endpoint `ready`
- `PUT /bmc/endpoints/{id}/monitoring` body `{enabled}`
- Error codes: `out_of_scope`, `forbidden_address`, `endpoint_exists`, `host_port_in_use`, `invalid_tls`, `invalid_pin`, `credential_required`, `review_stale`, `not_ready`, `version_conflict`.
- Endpoint JSON never contains password, ciphertext or pin bytes beyond `pin_sha256_hex` (public value). Credential JSON: `{username, version, last_validated_at, last_result}`.
- `bmc.Service` methods mirror these routes; it takes `secrets.KeyWrapper` (encrypt-only HPKE).

- [ ] **Step 1:** Tests: `TestEnrolThreeBMCsDistinctCredentials` (T14 API half: three devices, three endpoints, three envelope IDs, versions 1), `TestNoPlaintextAfterEnrol` (T16: dump every text/jsonb/bytea column of all tables as `dcim` superuser, API responses, audit rows and captured slog output; assert `FAKE_PASSWORD_1` appears nowhere), `TestOutOfScopeRefused` (no CIDR → 422 `out_of_scope`; 127.0.0.1 with covering CIDR → `forbidden_address`), `TestSiteIsolationBMC` (Review Focus 5), `TestEditResetsEndpoint` (PATCH host → status `pending`, monitoring false, job of old version marked stale), `TestMonitoringRequiresReady` (409 `not_ready`), `TestTestJobCoalesced` (two POST test → same job id), `TestReviewStale` (review with older job id → 409 `review_stale`), `TestCredentialsManageRequired` (inventory_admin without credentials.manage → 403).
- [ ] **Step 2:** Run `scripts/test.sh go-integration` → FAIL.
- [ ] **Step 3:** OpenAPI, `make generate`, service, handlers, audit events `bmc.endpoint.created|updated|archived`, `bmc.credential.replaced`, `bmc.test.requested`, `bmc.review.resolved`, `bmc.monitoring.changed` (no secret fields).
- [ ] **Step 4:** Run → PASS; `go-unit` PASS.
- [ ] **Step 5:** Commit `M4: BMC enrolment API (W14, W15)`.

### Task 6: Collector job runner (T14, T15, T17, T20, T23 end to end)

**Files:** Create `backend/internal/collector/runner.go`, `claim.go`, `result.go`; modify `cmd/dcim/main.go` (`runBackground` collector starts runner; config `COLLECTOR_ONBOARDING_WORKERS` default 4, range 1..20); test `backend/internal/collector/runner_integration_test.go`.

**Interfaces:**
- `func NewRunner(pool *pgxpool.Pool, w secrets.KeyWrapper, sessions *redfish.Sessions, opt Options) *Runner`; `(*Runner).Run(ctx)`; `Options{Owner string; Workers int; Lease time.Duration /*120s*/; Poll time.Duration /*1s*/; Deadline time.Duration /*90s*/; Now func() time.Time}`.
- Claim: `UPDATE bmc_jobs SET status='running', fence=fence+1, lease_owner, lease_expires_at ... WHERE id = (SELECT id ... status='queued' OR (status='running' AND lease_expires_at < now() AND attempts < 2) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`.
- Finish: one transaction; `UPDATE bmc_jobs ... WHERE id=$1 AND fence=$2 AND status='running'`; if 0 rows → discard. Endpoint updated only if `row_version = job.endpoint_row_version` and credential version matches.
- Result JSON: `{connectivity, tls_reason?, error_code?, elapsed_ms, discovery?: Discovery, identity_check: {inventory_serial, discovered_serial, discovered_service_tag, match: "match"|"mismatch"|"no_inventory_serial"|"multiple_systems"}}`.

- [ ] **Step 1:** Tests with three `mock.Server`s on 127.0.0.1 via a test-only `Scope` that allows loopback (constructor `redfish.TestScopeAllowLoopback()` in a `_test`-only file; production scope never allows loopback): `TestThreeBMCsEndToEnd` (T14: each endpoint ready, each mock saw only its own username), `TestOneWrongPassword` (T15: that endpoint `failed`/`auth_failed`, exactly 1 login attempt on its mock, others `ready`), `TestTamperedEnvelopeFailsClosed` (T17: flip a ciphertext byte → job `failed`, `error_code: credential_unreadable`, zero requests to mock), `TestPinChangeDisablesMonitoring` (T20), `TestMultiSystemNeedsReview` (T23), `TestSerialMismatchNeedsReview`, `TestStaleJobResultDiscarded` (Review Focus 3), `TestExpiredLeaseReclaimedOnce` (fence increments; old owner's finish discarded), `TestNoPlaintextInLogs` (captured slog contains no password or token).
- [ ] **Step 2-4:** Fail, implement, pass. Password buffer zeroed after `Sessions.Client` login completes.
- [ ] **Step 5:** Commit `M4: collector onboarding job runner (W16, W17)`.

### Task 7: Bulk CSV preview and commit (W15, T18)

**Files:** Modify `api/openapi.yaml`; create `backend/internal/bmc/importcsv.go`, `backend/internal/httpapi/bmc_import_handlers.go`; tests `backend/internal/bmc/importcsv_test.go`, integration in `bmc_integration_test.go`.

**Interfaces:**
- `POST /bmc/imports` (multipart `file`, `site_id`; TLS defaults `tls_mode`, `ca_pem` or per-row `pin_sha256` column) → `{batch_id, expires_at, rows:[{row_no, asset_tag, hostname, bmc_ip, outcome, message_code}]}`; outcomes at preview: `accepted`, `already_imported`, `invalid`, `identity_mismatch` (asset tag and hostname point to different devices), `credential_required` (empty password). Live outcomes (`tls_failed`, `auth_failed`, `unreachable`, `unsupported`) appear later on each endpoint's test job.
- `POST /bmc/imports/{id}/commit` → creates endpoints for `accepted` rows, enqueues tests, returns per-row results; `DELETE /bmc/imports/{id}` cancels. Expired batches cancelled by API on next access and by a sweep in the collector loop every minute.
- `func ParseCSV(r io.Reader, maxRows int) iter.Seq2[Row, error]` with header exactly the plan's columns plus optional `pin_sha256`.

- [ ] **Step 1:** Tests: `TestParseCSVLimits` (5,001 rows → `too_many_rows`; >10 MB → 413; missing column → `invalid_header`; formula-looking cells kept as data), `TestPreviewNoSecretReturned` (response and `bmc_import_rows` contain no password), `TestDuplicateRowsInFile` (second row same IP → `invalid`/`duplicate_in_file`), `TestReimportNoDuplicate` (Review Focus 4), `TestPartialCommit` (one invalid row, two accepted → two endpoints), `TestCancelRevokesStaged` (envelopes status `revoked`), `TestExpiryRevokesStaged`.
- [ ] **Step 2-4:** Fail, implement, pass.
- [ ] **Step 5:** Commit `M4: BMC bulk CSV preview and commit (W15)`.

### Task 8: Frontend (W14, W15 UI)

**Files:** Create `frontend/src/features/bmc/{ManagementCidrsPage.tsx, BmcTab.tsx, EnrolDialog.tsx, ReviewDialog.tsx, BmcImportPage.tsx, bmc.ts, bmc.test.tsx}`; modify routes, device detail tabs, settings navigation; regenerate `schema.gen.ts`.

**Interfaces:** consumes Task 5 and 7 endpoints. Indonesian labels: tab `BMC`, statuses `Menunggu uji`, `Sedang diuji`, `Gagal`, `Perlu tinjauan`, `Siap`; connectivity `Terjangkau`, `Tidak terjangkau`, `Autentikasi gagal`, `TLS gagal`, `Tidak diketahui`; monitoring toggle `Pemantauan aktif`. Password field `autocomplete="new-password"`, cleared from state after submit, never in `localStorage`/URL. Job polling every 2 s while `queued|running`, stops on unmount. Missing values render `—`.

- [ ] **Step 1:** Vitest: `renders status as colour and text`, `password cleared after submit`, `shows review dialog for needs_review with both serials`, `monitoring toggle disabled unless ready`, `import preview lists per-row outcome without password column`, `empty, loading and error states for CIDR list and BMC tab`.
- [ ] **Step 2-4:** `scripts/test.sh web-unit` fail, implement with mockup components, pass.
- [ ] **Step 5:** Commit `M4: BMC onboarding UI (W14, W15)`.

### Task 9: E2E with mock BMCs, docs and gate

**Files:** Modify `compose.yaml` / e2e overlay (service `mockbmc-1..3` from test image, network `bmcnet` subnet `192.0.2.0/24`, collector attached, IPs `.11-.13`), `scripts/test-e2e.sh` (write mock CA/pins, seed CIDR `192.0.2.0/24`), `frontend/e2e/bmc.spec.ts`; `docs/progress.md`, `docs/runbooks/bmc-onboarding.md` (screenshots from running app), `backend/testdata/redfish/README.md`.

- [ ] **Step 1:** Playwright: `enrol BMC with pin, test, ready, enable monitoring`; `wrong password shows Autentikasi gagal and only that endpoint`; `serial mismatch goes to Perlu tinjauan and resolves`; `CSV import preview and commit three rows`; `site viewer cannot see BMC credentials metadata of other site`.
- [ ] **Step 2:** Run `scripts/test-e2e.sh` → PASS; run `scripts/test.sh` → PASS.
- [ ] **Step 3:** Independent review agent over the M4 diff; fix findings with regression tests.
- [ ] **Step 4:** Update `docs/progress.md` (M4 work items, actual results, T61 skipped: no lab authorisation), ADR-0007 Accepted.
- [ ] **Step 5:** Commit `M4: e2e, runbook, progress (W14-W18)`; milestone report in plan 15.1 format.
