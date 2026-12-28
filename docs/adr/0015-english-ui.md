# ADR-0015: English user interface

- Status: Accepted (supersedes the "UI language" section of ADR-0002 only)
- Date: 2026-12-17

## Context

ADR-0002 kept the approved mockup's Indonesian interface text. Plan section 1
asked for an English UI first. The owner now asks for English: an
implementation handoff (`redesign-advice/invenio-english-translation-handoff.md`)
sets the terminology and file-by-file wording.

## Options

1. **English only (chosen).** One shipped language, no toggle, no i18n library.
2. English and Indonesian with a language switch. Rejected: a new feature, an
   i18n dependency and two sets of copy to keep in step; nobody asked for it.
3. Keep Indonesian. Rejected: the owner asked for English.

## Decision

- Every app-generated, user-facing text is English: the web UI (labels,
  messages, accessible names, chart text), alert titles and automatic history
  reasons written by the collector, outbound notifications, the Excel energy
  report and the demo seed.
- `<html lang="en">`; numbers and dates use `en-GB` (day first, 24-hour clock,
  decimal point). Time zones (site and display, Asia/Jakarta fallback) and
  UTC calendar dates are unchanged.
- Units stay: measured input current in A first, W/kW, kWh, °C, RPM, U. Missing
  data stays "—"; ampere is never derived from watts.
- Nothing else changes: API contracts, error codes, enum values, URLs, query
  keys, permissions, database schema and business rules.
- Not translated: user data (names, descriptions, reasons, notes), raw BMC and
  vendor messages, audit records, and the brand "Invenio — DCIM For Good
  People". Alerts written before this change keep their stored Indonesian
  title in the database; the API shows known generated titles in English on
  read (exact legacy templates only, unknown text untouched).
- `mockup/` stays the approved Indonesian visual reference and is not edited.
  Historical ADRs, plans and screenshots stay as written.
- The CSV import keeps accepting `ya`/`tidak` beside `true`/`false` for
  compatibility.

## Consequences

Tests assert English text. Indonesian words left in the source are listed as
intentional exceptions in `docs/progress.md`.
