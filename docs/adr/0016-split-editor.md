# ADR-0016: Split editor for create and edit forms

- Status: Accepted
- Date: 2026-12-17

## Context

Create and edit forms open in a narrow dialog with one long column. The owner
asked for a preview on the left and the form on the right, so a record can be
checked before it is saved. A UI/UX handoff
(`redesign-advice/invenio-split-editor-uiux-handoff.md`) describes the
pattern; ADR-0002 keeps the mockup's look and components.

## Options

1. **Wide dialog with a preview pane (chosen).** Same entry points (Add/Edit
   buttons), same Radix dialog, an opt-in `split-editor` class; no new routes.
2. Full-page editor routes. Rejected: new navigation, deep links and back
   behaviour for no gain over a dialog.
3. Keep the single column. Rejected: the owner asked for the preview.

## Decision

- A shared shell in `frontend/src/components/editor/` (dialog, sections,
  preview, notice). Header and footer stay put; the two panes scroll on their
  own. Below 900 px the panes stack with the form first; on phones the dialog
  fills the screen.
- The preview is read-only and built only from the draft and from data the app
  already loads (device type, rack elevation). It never shows a measured value
  that does not exist, never shows secrets, and never stands in for a server
  check: rack placement is still confirmed by the server dry run.
- Cancel, Escape, the close button and a click outside ask before discarding a
  changed form.
- Forms keep their validators, payloads, row versions, query invalidation and
  error codes. No API, schema or dependency change.
- Short confirmations (archive, release, ack/resolve, passwords, MFA) stay
  compact dialogs.
- Existing `.overlay` dialogs are not changed.

## Consequences

Device, rack and placement editors move first, then the other create/edit
forms. Tests that open these dialogs find fields by the same labels; the
submit button sits in the footer, still inside the form.
