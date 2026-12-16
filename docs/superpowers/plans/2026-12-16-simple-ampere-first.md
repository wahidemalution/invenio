# Simple records, ampere first Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fewer menu items, an overview that leads with ampere per rack, and IPAM networks typed IPMI/Internet/Lokal whose addresses link straight to a device.

**Architecture:** Menu items gain a `hidden` flag (routes and page titles stay). `GET /monitoring/power` gains `open_alerts` per group; the overview renders a rack ampere table from it. `ip_addresses` gains a nullable `device_id`, kept consistent with `interface_id` by a database trigger; the API and forms accept a device directly.

**Tech Stack:** Go 1.27, PostgreSQL, Goose, sqlc, OpenAPI 3.1, React + TypeScript + TanStack Query, Vitest, Playwright. All via Docker scripts.

**Spec:** `docs/superpowers/specs/2026-12-16-simple-ampere-first-design.md`, decision `docs/adr/0014-simple-records-and-ampere-first.md`.

## Global Constraints

- Ampere is never derived from watts. No reading = `null` / "—" (AGENTS.md).
- A rack total with unread servers always says how many were read: "`x` dari `y` server terbaca".
- UI text Indonesian; API codes English. No em dash in UI copy.
- No visual redesign: reuse `Section`, `Table`, `Stat`, `Status`, `SelectField` from `components/ui` and existing classes.
- Nothing deleted: hidden pages stay routed and reachable by URL.
- OpenAPI first, then `make generate` (sqlc + `schema.gen.ts`); never hand-edit `.gen.go` / `schema.gen.ts`.
- Migrations forward-only; next file is `backend/migrations/00019_address_device.sql`.
- Tests via `scripts/test.sh go-unit|go-integration|web-unit` and `scripts/test-e2e.sh` only (resource caps).
- Commit as the repo's author: `git -c user.name=wahidemalution -c user.email=wahidemalution@gmail.com commit ...`, with the `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer.

## Review Focus

- A rack with servers but none reporting current: row shows "—" and "0 dari 3 server terbaca", sorted after racks with readings. (Task 3 test)
- A site with no racks or no servers: overview panel shows the empty state, not a crash or a 0 A total. (Task 3 test)
- Opening a hidden page by URL (e.g. `/monitoring/energy`) still shows its title in the header. (Task 1 test)
- Address with an interface of device A and `device_id` of device B: rejected by the database, 409 `address_device_mismatch`. (Task 4 + 5 tests)
- Device picker in the address form only offers devices of the prefix's site; a global prefix offers devices of all writable sites. (Task 6 test)

---

### Task 1: Menu: hide screens, regroup

**Files:**
- Modify: `frontend/src/app/navigation.ts`, `frontend/src/app/AppShell.tsx`
- Test: `frontend/src/app/app.test.tsx`

**Interfaces:**
- Produces: `NavItem.hidden?: boolean`. `navigation` still lists every item (so `findNavItem` resolves titles); sidebar, mobile nav and search skip `hidden` items.

- [ ] **Step 1: Failing tests** in `app.test.tsx`:
  - sidebar link names equal, in order: `Ikhtisar, Rack, Perangkat, Jaringan IP, Alert, Site & Ruangan, Tipe Perangkat, Akun saya, Pengguna, Audit, Collector & Kredensial, Sistem` (admin user);
  - none of `Koneksi, Alamat IP, VLAN & VRF, Kesehatan, Daya & Termal, Laporan Energi, Event Log, Pemeliharaan` is a sidebar link;
  - rendering `/monitoring/energy` shows heading "Laporan Energi".
- [ ] **Step 2:** `scripts/test.sh web-unit` → the new tests fail.
- [ ] **Step 3: Implement.** Groups: `Workspace` [Ikhtisar]; `Infrastruktur` [Rack, Perangkat, Koneksi(hidden)]; `Jaringan` [Jaringan IP (to `/ipam/prefixes`, summary "Jaringan IPMI, Internet dan Lokal per site, dengan IP yang dipakai perangkat."), Alamat IP(hidden), VLAN & VRF(hidden)]; `Monitoring` [Alert, Kesehatan, Daya & Termal, Laporan Energi, Event Log (all hidden)]; `Operasi` [Pemeliharaan(hidden)]; `Pengaturan` [Site & Ruangan, Tipe Perangkat, then existing items]. Groups whose items are all hidden are not rendered. Filter `hidden` in `AppShell.tsx` where the sidebar (line ~28), `navItems` for search (line ~72) and the mobile dialog are built.
- [ ] **Step 4:** `scripts/test.sh web-unit` → PASS (fix other unit tests that assert removed sidebar links).
- [ ] **Step 5: Commit** "Hide screens the owner does not use (ADR-0014)".

### Task 2: Open alerts in the power summary

**Files:**
- Modify: `backend/queries/alerts.sql` (`DevicePowerRows`), `backend/internal/httpapi/noc_handlers.go`, `api/openapi.yaml` (`PowerGroup`, `PowerSummary.devices`)
- Generated: `backend/internal/store/alerts.sql.gen.go`, `frontend/src/api/schema.gen.ts`
- Test: `backend/internal/httpapi/noc_integration_test.go` (power test near line 225)

**Interfaces:**
- Produces: `PowerGroup.open_alerts: integer` (required) on total, sites and racks; `devices[].open_alerts: integer`. Counts alerts with `device_id` of a server in the group and `status <> 'resolved'`.

- [ ] **Step 1: Failing test:** in the existing power test insert one `open` and one `resolved` alert for `dev1` (rule `component_warning`), place `dev1` in `l.rack`, then assert `racks[0].open_alerts == 1`, `total.open_alerts == 1`, `devices[0].open_alerts == 1`.
- [ ] **Step 2:** `scripts/test.sh go-integration` → FAIL (field missing).
- [ ] **Step 3: Implement.** Add to `DevicePowerRows` select: `(SELECT count(*) FROM alerts al WHERE al.device_id = d.id AND al.status <> 'resolved')::int AS open_alerts`. Add `OpenAlerts int \`json:"open_alerts"\`` to `powerGroupDTO` (summed in `add`) and `devicePowerDTO`. Update OpenAPI, run `make generate`.
- [ ] **Step 4:** `scripts/test.sh go-integration` and `go-unit` → PASS.
- [ ] **Step 5: Commit** "Count open alerts per rack in the power summary".

### Task 3: Overview leads with ampere per rack

**Files:**
- Create: `frontend/src/features/overview/RackAmps.tsx`
- Modify: `frontend/src/features/overview/OverviewPage.tsx`, `frontend/src/features/power/power.ts`
- Test: `frontend/src/features/overview/overview.test.tsx` (create if absent; follow `features/power/power.test.tsx` mocking style)

**Interfaces:**
- Consumes: `api.monitoringPower({ site_id })` → `PowerSummary` with `open_alerts` (Task 2).
- Produces: `sortRacksByAmps(racks: PowerSummary['racks']): PowerSummary['racks']` in `power.ts` (amps desc, `null` last, then name); `readText(g: PowerGroup): string` → `"${g.amps_fresh} dari ${g.total} server terbaca"`; component `RackAmps({ siteId }: { siteId?: string })`.

- [ ] **Step 1: Failing tests:**
  - `sortRacksByAmps` on `[A null, B 3.2, C 7.5]` → `[C, B, A]`;
  - `RackAmps` with racks `R1 {amps: 7.5, amps_fresh: 2, total: 3, open_alerts: 1}` and `R2 {amps: null, amps_fresh: 0, total: 3, open_alerts: 0}` renders table "Ampere per rack" with rows in order R1, R2; R1 cells `7,5 A`, `2 dari 3 server terbaca`, `1 issue`; R2 cells `—`, `0 dari 3 server terbaca`, `Tidak ada`; R1 name links to `/infrastructure/racks/<id>`;
  - empty `racks` → text "Belum ada server di rack.";
  - overview stat labelled "Arus terpantau" shows `ampsText(total.amps)` and foot `readText(total)`; no "Riwayat daya" section on the overview.
- [ ] **Step 2:** `scripts/test.sh web-unit` → FAIL.
- [ ] **Step 3: Implement.** `RackAmps` is a `Section` (title "Ampere per rack", detail "Arus input terukur dari BMC. Server tanpa data arus tidak dihitung.", link to `/infrastructure/racks`, action "Semua rack") wrapping `QueryState` and a `Table` with columns Rack (name + site name small), Arus, Server terbaca, Issue (`Status` tone `danger` when > 0, text `n issue`). In `OverviewPage.tsx` replace `<PowerHistory …/>` with `<RackAmps siteId={site} />` and change the power `Stat` to "Arus terpantau" (watts moves into the foot: `${wattsText(watts)} · ${readText}`). Use `MONITOR_REFRESH_MS` like `useRackPower`. Remove the "Kapasitas rack" panel only if the page then repeats rack info twice; otherwise keep it.
- [ ] **Step 4:** `scripts/test.sh web-unit` → PASS.
- [ ] **Step 5: Commit** "Overview leads with ampere per rack".

### Task 4: Address can point at a device (schema)

**Files:**
- Create: `backend/migrations/00019_address_device.sql`
- Modify: `backend/queries/ipam.sql` (`CreateAddress`, `UpdateAddress`, `AddressView`, `ListAddresses`, `CountDeviceAddresses`)
- Test: `backend/internal/httpapi/ipam_integration_test.go` → extend `TestIPAMDatabaseConstraintsWithoutTheService`

**Interfaces:**
- Produces: column `ip_addresses.device_id uuid NULL`; trigger `ip_address_device_rules()` (BEFORE INSERT/UPDATE OF device_id, interface_id, site_id): when `interface_id` set and `device_id` null → set `device_id` from the interface; when both set and differ → `RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'ip_addresses_device_matches_interface'`; when `device_id` set → `site_id` must equal the device's site (set it when null; else raise with constraint `ip_addresses_device_site`). FK `(device_id) REFERENCES devices(id) ON DELETE RESTRICT`, index `WHERE device_id IS NOT NULL`. Backfill `device_id` from existing interface bindings. Views select `d.id/d.name` via `LEFT JOIN devices d ON d.id = a.device_id`; `ListAddresses` `device_id` filter uses `a.device_id`; `unassigned` means `a.device_id IS NULL`.

- [ ] **Step 1: Failing test:** raw SQL inserts: device-only address OK and `site_id` filled; interface of device A + `device_id` B → error constraint `ip_addresses_device_matches_interface`; device of another site → `ip_addresses_device_site`; existing interface-bound row has `device_id` after migration.
- [ ] **Step 2:** `scripts/test.sh go-integration` → FAIL.
- [ ] **Step 3: Implement** migration + queries; `make generate`.
- [ ] **Step 4:** `scripts/test.sh go-integration` → PASS (existing IPAM tests unchanged).
- [ ] **Step 5: Commit** "Let an IP address point at a device directly".

### Task 5: Address API accepts `device_id`

**Files:**
- Modify: `api/openapi.yaml` (create/update address bodies), `backend/internal/httpapi/ipam_address_handlers.go`, error mapping for the two new constraints
- Test: `backend/internal/httpapi/ipam_integration_test.go` (new `TestIPAMAddressBoundToDevice`)

**Interfaces:**
- Consumes: Task 4 schema.
- Produces: `createAddressRequest.DeviceID *string json:"device_id"`; `updateAddressRequest.DeviceID optional[string]`. `addressSite(prefixSite, iface, device)` checks the device's site like the interface's. Errors: 409 `address_device_mismatch`, 409 `address_site_mismatch` (existing code reused for device site). Device must be readable and writable to the caller (404 when not visible, same as interfaces). Audit detail gains `device_id`.

- [ ] **Step 1: Failing test:** create address in an IPMI prefix with `device_id` only → 201, body `device_id`, `device_name` set, `interface_id` null; list `?device_id=` returns it; PATCH `device_id: null` unbinds; interface of other device + device_id → 409 `address_device_mismatch`; device in another site → 409 `address_site_mismatch`; viewer of site B cannot bind a site-A device (404).
- [ ] **Step 2:** `scripts/test.sh go-integration` → FAIL.
- [ ] **Step 3: Implement**; `make generate`.
- [ ] **Step 4:** `scripts/test.sh go-integration` + `go-unit` → PASS.
- [ ] **Step 5: Commit** "Address API takes a device".

### Task 6: IPAM screens: network type, device picker, used IPs

**Files:**
- Modify: `frontend/src/features/inventory/PrefixesPage.tsx`, `frontend/src/features/inventory/ipam.ts`, `frontend/src/features/inventory/AddressesPage.tsx`
- Create: `frontend/src/features/inventory/DevicePicker.tsx`, `frontend/src/features/inventory/PrefixAddresses.tsx`
- Test: `frontend/src/features/inventory/ipam.test.tsx`, `ipam.test.ts`; e2e `frontend/tests/e2e/stage3-ipam.spec.ts`

**Interfaces:**
- Consumes: Task 5 API.
- Produces: in `ipam.ts`: `networkTypes = [{value:'ipmi',label:'IPMI'},{value:'internet',label:'Internet'},{value:'local',label:'Lokal'}]`; `networkTypeLabel(role: string | null): string` (known value → label, other text → as is, null → "—"). `DevicePicker({ siteId, value, onChange, idPrefix })` lists active devices of `siteId` (all readable when undefined) via `api.devices`. `PrefixAddresses({ prefix })` lists `api.addresses({ prefix_id })` as a table "IP terpakai di <network>": IP, Perangkat (link to device, or "Belum dipakai perangkat"), Status, Deskripsi.

- [ ] **Step 1: Failing tests:** `networkTypeLabel('ipmi') === 'IPMI'`, `('produksi') === 'produksi'`, `(null) === '—'`; prefix form shows select "Jenis jaringan" with IPMI/Internet/Lokal and saves `role: 'ipmi'`; prefix table column header "Jenis" shows "IPMI"; expanding a prefix shows utilisation and table "IP terpakai di 192.0.2.0/24" with device link; address form shows "Perangkat" picker, submits `device_id`, and the interface binder appears only after a device is picked and lists only that device's interfaces.
- [ ] **Step 2:** `scripts/test.sh web-unit` → FAIL.
- [ ] **Step 3: Implement.** Page title "Jaringan IP", detail "Jaringan IPMI, Internet dan Lokal per site." The "Lihat utilisasi" button becomes "Lihat IP" and the expanded row shows `Utilization` then `PrefixAddresses`. Address list column "Terikat ke" shows `device_name` and adds `:interface_name` only when present.
- [ ] **Step 4:** `scripts/test.sh web-unit` → PASS; update `stage3-ipam.spec.ts` for the renamed button/labels and add one flow: create prefix type IPMI, add address with device only, see it under "Lihat IP". Run `scripts/test-e2e.sh` → PASS.
- [ ] **Step 5: Commit** "IPAM: network type, device picker, used IPs per network".

### Task 7: Gate

- [ ] `scripts/test.sh` → all PASS; `scripts/test-e2e.sh` → all PASS (fix specs that clicked hidden sidebar links by using `page.goto`).
- [ ] `scripts/demo.sh` → open https://localhost:9444, check overview, rack page, Jaringan IP on desktop and 390 px width, light and dark theme; record the click-through (antislop R-35).
- [ ] Update `docs/progress.md` (new section "ADR-0014 simplification" with work items, commands, results).
- [ ] Commit, `git push origin develop`. Do not touch the canary stack.
