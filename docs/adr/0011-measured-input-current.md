# ADR-0011: Measured input current (ampere) per power supply

Status: Accepted (extends ADR-0008 and ADR-0009, written before implementation)

## Context

The owner wants ampere next to watts. They run Dell R620 and R720 (iDRAC7),
R630 and R730 (iDRAC8) and R640 (iDRAC9), and collected Redfish output of two
of them on 2026-12-14:

- **R640**: each entry of `Power.PowerSupplies` links to a Dell sensor through
  `Oem.Dell.DellPowerSupply.Links.DellPSNumericSensorCollection`. It returned
  `CurrentReading: 6, UnitModifier: -1, ReadingUnits: "Amps"`, which is 0.6 A,
  while the same supply reported 155.75 W at 228 V.
- **R630**: the Power resource has no current reading or link. It reports
  `PowerInputWatts: 900` for both supplies while the host draws 203 W, so that
  field is a rating there, not a measurement.

R620, R720 and R730 output has not been seen.

## Decisions

1. **New metric `current_a`**, unit `A`, one series per power supply plus an
   aggregate (empty scope) for the server. Retention, rollups and charts are
   those of every other metric.
2. **Sources, first that answers wins**: the Dell sensor above (seen on real
   hardware), then the standard `PowerSupplyMetrics.InputCurrentAmps` (from the
   Redfish schema, tested with synthetic data only).
3. **The Dell reading is used only with unit `Amps` and an explicit
   `UnitModifier`.** Without them the scale is unknown and nothing is stored.
4. **The aggregate exists only when every installed supply was read.** With one
   supply missing, the sum would look like a real but lower load.
5. **Ampere is never calculated from watts.** Power factor and phase are
   unknown. A server that reports no current shows "—".
6. **Rack and site sums state how many servers they cover.** They are plain
   sums of server input current. They say nothing about the load of one PDU,
   feed or phase.
7. **`PowerInputWatts` and `LastPowerOutputWatts` stay unused**, because at
   least one firmware fills the former with a rating.

## Consequences

- Two or three more requests per server in the 60 s telemetry poll.
- The Dell sensor has a resolution of 0.1 A, so small servers show coarse steps.
- iDRAC7 and iDRAC8 show watts only for now. Dell's SNMP MIB has an amperage
  probe table, but SNMP is a new protocol with its own credentials and network
  rules, and needs the owner's decision and its own ADR.
