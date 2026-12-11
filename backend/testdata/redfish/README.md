# Redfish fixtures

The synthetic Redfish trees live in `backend/internal/redfish/mock/fixtures/`
(embedded into the mock server and the `mockbmc` test binary; Go cannot import
`testdata` directories). Regenerate them with
`python3 -I backend/internal/redfish/mock/fixtures/generate.py backend/internal/redfish/mock/fixtures`.

Rules:

- Synthetic or sanitised data only. No real serial numbers, service tags, MAC addresses, hostnames, IPs or credentials.
- Addresses come from documentation ranges (`192.0.2.0/24`, `2001:db8::/32`).
- Every fixture carries a top-level `"_fixture"` note saying it is synthetic.
- Sanitised captures from real hardware require owner authorisation and a review of the diff before commit.

| Fixture | Shape |
|---|---|
| `generic` | one system `Systems/1`, modern `PowerSubsystem`/`ThermalSubsystem`, no `LogServices` |
| `dell-idrac8` | Dell OEM root, `System.Embedded.1`, legacy `Power`/`Thermal` (PowerControl 212 W, RPM fans), `SimpleStorage`, SEL, service tag in `SKU` |
| `dell-idrac9` | Dell OEM root with `Vendor`, `PowerSubsystem`/`ThermalSubsystem`, `EnvironmentMetrics` (212 W), two DIMMs, two disks and a RAID volume, SEL with OK/Warning/Critical (`MEM0001`) entries |
| `multi-system` | two systems behind one manager (needs operator mapping) |

## Mock BMCs in tests

- Go tests: `mock.New(t, fixture, mock.Creds{...})` serves a fixture over TLS on loopback (allowed only inside test binaries).
- E2E: `compose.e2e.yaml` runs `backend/cmd/mockbmc` (test image `backend/Dockerfile.mockbmc`, never the production image) as `mockbmc-1..3` on the internal network `bmcnet` (`192.0.2.11` generic, `.12` dell-idrac8, `.13` dell-idrac9). `scripts/test-e2e.sh` writes one synthetic password per mock into `.secrets-e2e/mockbmc/` and passes the pins each mock writes at start-up to Playwright.
