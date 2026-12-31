import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field } from './Field'
import { pastedCells, type Row, type RowColumn } from './rows'

interface RowsEditorProps {
  columns: RowColumn[]
  rows: Row[]
  empty: Row
  max: number
  onChange: (rows: Row[]) => void
  /** True when nothing was entered in the row, so a smaller quantity may drop it. */
  isEmpty?: (row: Row, index: number) => boolean
}

/** One row for each thing to add: set the quantity, then type, scan or paste what differs. */
export function RowsEditor({ columns, rows, empty, max, onChange, isEmpty = r => Object.values(r).every(v => !v.trim()) }: RowsEditorProps) {
  const [typed, setTyped] = useState<string | null>(null)
  const [left, setLeft] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  function resize(text: string) {
    setTyped(text)
    if (!/^\d+$/.test(text.trim()) || Number(text) < 1) return
    let size = Math.min(Number(text), max)
    // Filled rows stay: "1" may be the start of "12".
    while (size < rows.length && rows.slice(size).some((r, i) => !isEmpty(r, size + i))) size++
    setLeft(0)
    onChange(Array.from({ length: size }, (_, i) => rows[i] ?? empty))
  }
  function paste(at: number, column: number, e: ClipboardEvent) {
    const cells = pastedCells(e.clipboardData.getData('text'), columns.length - column)
    if (!cells) return
    e.preventDefault()
    const next = [...rows]
    cells.forEach((line, n) => {
      next[at + n] = { ...(next[at + n] ?? empty), ...Object.fromEntries(line.map((v, c) => [columns[column + c]!.key, v])) }
    })
    setLeft(Math.max(0, next.length - max))
    onChange(next.slice(0, max))
  }
  // A barcode scanner ends every code with Enter, which must not save the form.
  function enter(at: number, key: string, e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    list.current?.querySelector<HTMLInputElement>(`[data-cell="${at + 1}-${key}"]`)?.focus()
  }

  return <>
    <Field label="Quantity" className="rows-quantity" inputMode="numeric" autoComplete="off" value={typed ?? String(rows.length)} hint={`Up to ${max} at a time.`}
      onChange={e => resize(e.target.value)} onBlur={() => setTyped(null)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} />
    <div ref={list} className={`serial-rows cols-${columns.length}`}>
      {rows.map((r, i) => <div key={i} className="serial-row">
        {columns.map((c, n) => <Field key={c.key} label={`${c.label} ${i + 1}`} value={r[c.key] ?? ''} maxLength={c.maxLength} spellCheck={false} autoComplete="off" data-cell={`${i}-${c.key}`}
          onPaste={e => paste(i, n, e)} onKeyDown={e => enter(i, c.key, e)} onChange={e => onChange(rows.map((o, m) => m === i ? { ...o, [c.key]: e.target.value } : o))} />)}
        <Button type="button" variant="ghost" size="icon" aria-label={`Remove row ${i + 1}`} title="Remove row" disabled={rows.length === 1} onClick={() => { setLeft(0); onChange(rows.filter((_, m) => m !== i)) }}><X /></Button>
      </div>)}
    </div>
    {left > 0 && <p className="field-error" role="status">{`Only ${max} rows fit. ${left} pasted ${left === 1 ? 'row was' : 'rows were'} left out.`}</p>}
    <div><Button type="button" variant="outline" size="sm" disabled={rows.length >= max} onClick={() => onChange([...rows, empty])}><Plus />Add row</Button></div>
  </>
}

const LISTED = 12
/** The rows as they will be saved, shortened when there are many. */
export function RowsPreview({ label, rows }: { label: string; rows: { main: string; missing: string; note?: string }[] }) {
  return <ol className="part-preview-list" aria-label={label}>
    {rows.slice(0, LISTED).map((r, i) => <li key={i}><span className={r.main.trim() ? 'mono' : 'muted'}>{r.main.trim() || r.missing}</span>{r.note?.trim() && <small>{r.note.trim()}</small>}</li>)}
    {rows.length > LISTED && <li className="muted">and {rows.length - LISTED} more</li>}
  </ol>
}
