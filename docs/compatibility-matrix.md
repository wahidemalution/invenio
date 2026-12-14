# Hardware compatibility matrix

Status: **no hardware verified; one R640 in canary.** Rows move to *Verified* only with evidence
from a real device, read with the owner's permission (plan test T61). Results
with mock BMCs never count as hardware support.

## The owner's models

| Model | BMC generation | Adapter that will be tried | State |
|---|---|---|---|
| Dell PowerEdge R620 | iDRAC7 | Dell legacy | not verified. iDRAC7 needs firmware with Redfish (2.40.40.40 or later, to be confirmed on the device); without it the BMC cannot be monitored |
| Dell PowerEdge R720 | iDRAC7 | Dell legacy | not verified, same remark |
| Dell PowerEdge R630 | iDRAC8 | Dell legacy | not verified; the owner supplied one power answer by hand, used to design the reader |
| Dell PowerEdge R730 | iDRAC8 | Dell legacy | not verified |
| Dell PowerEdge R640 | iDRAC9 | Dell modern | one R640 (iDRAC 7.00.00.184, Redfish 1.17.0) read since 2026-12-14: state, power, measured ampere, temperatures, fans, 32 components and the hardware log. Two fixes were needed (ADR-0013, decisions 11 and 12). Values not yet compared with the iDRAC page, 24 hours not yet passed, so not verified |

Open question: where iDRAC7 and iDRAC8 report input current (ampere). Until a
device proves it, ampere shows "—" there. It is never calculated from watts.

## To record per device when the canary starts

| Model | BMC firmware | State | Telemetry | Components | Events | Ampere | Missing or odd | Evidence | Date |
|---|---|---|---|---|---|---|---|---|---|
| | | | | | | | | | |

## Covered by synthetic fixtures

| Fixture | Represents | Groups |
|---|---|---|
| `generic` | plain DMTF Redfish | state, telemetry, components, events |
| `dell-idrac8` | Dell legacy (`Power`, `Thermal`) | the same |
| `dell-idrac9` | Dell modern (`PowerSubsystem`, Dell sensors) | the same, plus measured ampere |
| `multi-system` | a chassis with two systems | onboarding review |
