# ADR-0002: UI kit from the approved mockup instead of Mantine

- Status: Accepted (deviation from plan ADR 003)
- Date: 2026-12-09
- Milestone: M0 (W03)

## Context

Plan ADR 003 selects React + Vite + TypeScript + **Mantine**, with a compact
border-first neutral console design (section 3).

The owner instructed: "untuk tampilan dashboard ambil dari mockup/" (take the
dashboard look from `mockup/`). The mockup is built with Tailwind CSS 4,
Radix primitives (`radix-ui`) and shadcn-style components
(`mockup/src/components/ui`, MIT), not Mantine. The plan also forbids a
duplicate styling framework, so using Mantine and Tailwind together is ruled out.

## Options

1. **Mantine, restyled to look like the mockup.** Matches plan ADR 003 but
   re-creates every component. It would drift from the mockup and duplicate
   work the mockup already did.
2. **Tailwind + Radix + the mockup's components (chosen).** Same look as the
   approved mockup, MIT-licensed, accessible Radix primitives, one styling
   system.
3. Both libraries. Rejected: violates "no duplicate styling framework".

## Decision

Option 2. The frontend copies `mockup/src/components/ui/*` (with the original
LICENSE) and `mockup/src/styles.css` (CSS variables for light and dark
themes, Inter font) into `frontend/src`. Mantine is not installed.

Everything else in plan ADR 003 stays: React, Vite, TypeScript, React Router,
TanStack Query/Table, Lucide, ECharts for product charts (M6), and a custom SVG
rack elevation (M2).

### UI language

The mockup's interface text is Indonesian. Plan section 1 says "UI English
initially, with locale preferences". Because the owner asked for the mockup's
look and the mockup is Indonesian, M0 keeps Indonesian labels. Labels live in
a few data modules (for example `src/app/navigation.ts`), so an i18n layer can
add English later without restructuring. API error codes stay stable English
identifiers as the plan requires.

## Consequences

- Design tokens (row height, radius, sidebar width) follow the mockup, which
  is close to plan section 3 (216 px sidebar vs 220 px, 57 px header vs 48 px).
  These are accepted as the mockup's choices.
- Tables in M2+ use TanStack Table for logic with the mockup's table component
  for markup.
- If the owner later prefers Mantine, this ADR is superseded and the
  components are swapped; routing, data and API layers are unaffected.
