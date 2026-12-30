import { useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

interface SplitEditorProps {
  title: string
  description?: ReactNode
  /** id of the one <form> inside `children`; the footer submit button points at it. */
  formId: string
  preview: ReactNode
  children: ReactNode
  submitLabel: string
  busyLabel?: string
  busy: boolean
  canSubmit?: boolean
  /** True once the form differs from what it opened with; closing then asks first. */
  dirty: boolean
  onClose: () => void
  footerNote?: ReactNode
  submitVariant?: 'default' | 'destructive'
  /** Start in the first field. For an editor over another dialog, whose focus trap undoes autoFocus. */
  focusForm?: boolean
}

/**
 * Wide create/edit dialog: a read-only preview on the left, the form on the
 * right, a fixed header and footer (ADR-0016). Cancel, Escape, the close
 * button and a click outside all go through one guard: a changed form asks
 * before its changes are dropped, and nothing closes while a save is running.
 */
export function SplitEditor({
  title, description, formId, preview, children, submitLabel, busyLabel = 'Saving…', busy, canSubmit = true, dirty, onClose, footerNote, submitVariant = 'default', focusForm = false
}: SplitEditorProps) {
  const [asked, setAsked] = useState(false)
  const confirming = asked && dirty
  const setConfirming = setAsked

  function requestClose() {
    if (busy) return
    if (dirty) setConfirming(true)
    else onClose()
  }

  const form = useRef<HTMLDivElement>(null)
  function focusFirst(e: Event) {
    if (!focusForm) return
    e.preventDefault()
    form.current?.querySelector<HTMLElement>('input, select, textarea')?.focus()
  }

  return <Dialog open onOpenChange={open => { if (!open) requestClose() }}>
    <DialogContent className="split-editor" showCloseButton={false} onOpenAutoFocus={focusFirst} {...(description ? {} : { 'aria-describedby': undefined })}>
      <header className="split-editor-head">
        <div className="split-editor-titles">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </div>
        <div className="split-editor-state">
          {dirty && <span className="split-editor-dirty">Unsaved changes</span>}
          <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={requestClose} disabled={busy}><X /></Button>
        </div>
      </header>
      <div className="split-editor-body">
        <section className="split-editor-preview" aria-label="Preview">{preview}</section>
        <div ref={form} className="split-editor-form">{children}</div>
      </div>
      <footer className="split-editor-foot">
        {confirming
          ? <div className="split-editor-confirm" role="alert">
            <p>Discard your changes? They have not been saved.</p>
            <div className="split-editor-actions">
              <Button type="button" variant="outline" onClick={() => setConfirming(false)} autoFocus>Keep editing</Button>
              <Button type="button" variant="destructive" onClick={onClose}>Discard changes</Button>
            </div>
          </div>
          : <>
            <p className="split-editor-note">{footerNote}</p>
            <div className="split-editor-actions">
              <Button type="button" variant="outline" onClick={requestClose} disabled={busy}>Cancel</Button>
              <Button type="submit" form={formId} variant={submitVariant} disabled={busy || !canSubmit}>{busy ? busyLabel : submitLabel}</Button>
            </div>
          </>}
      </footer>
    </DialogContent>
  </Dialog>
}

/** A titled group of fields. `optional` groups fold away and open by themselves when they hold an error. */
export function EditorSection({ title, description, optional, open: forceOpen = false, children }: {
  title: string; description?: ReactNode; optional?: boolean; open?: boolean; children: ReactNode
}) {
  const [open, setOpen] = useState(forceOpen)
  // Open when an error lands in a folded section (state adjusted during render, not in an effect).
  const [wasForced, setWasForced] = useState(forceOpen)
  if (forceOpen !== wasForced) {
    setWasForced(forceOpen)
    if (forceOpen) setOpen(true)
  }
  if (!optional) return <section className="editor-section">
    <div className="editor-section-head"><h3>{title}</h3>{description && <p>{description}</p>}</div>
    <div className="editor-fields">{children}</div>
  </section>
  return <details className="editor-section editor-optional" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><h3>{title}</h3>{description && <p>{description}</p>}</summary>
    <div className="editor-fields">{children}</div>
  </details>
}

/** Preview pane frame: heading, a note that nothing is saved yet, then the entity's preview. */
export function EditorPreview({ label = 'Preview', state = 'Draft, not saved', children }: { label?: string; state?: string; children: ReactNode }) {
  return <div className="editor-preview">
    <div className="editor-preview-head"><h3>{label}</h3><span>{state}</span></div>
    {children}
  </div>
}

/** One preview card: optional schematic, title line with an optional status, then facts. */
export function PreviewCard({ visual, title, subtitle, status, children }: {
  visual?: ReactNode; title: ReactNode; subtitle?: ReactNode; status?: ReactNode; children?: ReactNode
}) {
  return <div className="preview-card">
    {visual && <div className="preview-visual">{visual}</div>}
    <div className="preview-body">
      <div className="preview-title">
        <div><strong>{title}</strong>{subtitle && <span>{subtitle}</span>}</div>
        {status}
      </div>
      {children}
    </div>
  </div>
}

/** One short notice under a preview. Errors are announced; the rest is plain text. */
export function EditorNotice({ tone = 'info', title, children }: { tone?: 'info' | 'ok' | 'error'; title?: ReactNode; children?: ReactNode }) {
  return <div className={`editor-notice editor-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
    {title && <strong>{title}</strong>}
    {children && <div>{children}</div>}
  </div>
}
