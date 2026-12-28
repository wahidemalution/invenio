import { useEffect, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errorText } from '@/features/auth/messages'

/** Moves the focus to the first filter, for a control that is about to disappear. */
const focusFilters = (from: Element) => from.closest('.list-page')?.querySelector<HTMLElement>('form.table-toolbar :is(input, select)')?.focus()

/** Frame of an infrastructure list. When its dialog closes, the focus goes back to the control that opened it, or to the filters once that row is gone. */
export function ListPage({ dialogOpen, children }: { dialogOpen: boolean; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const last = useRef<HTMLElement | null>(null)
  const wasOpen = useRef(false)
  const returned = useRef<HTMLElement | null>(null)
  // Runs after every render: a deleted row leaves only when the list has been read again.
  useEffect(() => {
    const closed = wasOpen.current && !dialogOpen
    wasOpen.current = dialogOpen
    if (closed) returned.current = last.current
    const el = returned.current
    if (dialogOpen || !el || !root.current) return
    if (el.isConnected) { if (closed) el.focus(); return }
    returned.current = null
    if (closed || document.activeElement === document.body) focusFilters(root.current)
  })
  // Events of dialogs and menus arrive here too, through their portals. A menu button opened with the mouse gets no focus, hence the press.
  const remember = (e: SyntheticEvent<HTMLElement>) => {
    const el = (e.target as Element).closest<HTMLElement>('button, a, input, select')
    if (el && e.currentTarget.contains(el)) last.current = el
  }
  return <div ref={root} className="list-page" onFocus={remember} onPointerDownCapture={remember}>{children}</div>
}

/** Filter row of an infrastructure list (ADR-0024). Labels are for screen readers; the empty choice names each filter. */
export function ListToolbar({ label, filtered, onClear, count, children }: { label: string; filtered: boolean; onClear: () => void; count?: string; children: ReactNode }) {
  return <form className="table-toolbar" role="search" aria-label={label} onSubmit={e => e.preventDefault()}>
    {children}
    {/* The button disappears with the filters, so the focus goes to the first of them. */}
    {filtered && <Button type="button" variant="ghost" onClick={e => { focusFilters(e.currentTarget); onClear() }}>Clear filters</Button>}
    {count !== undefined && <p className="list-count" role="status">{count}</p>}
  </form>
}

/** "23 racks", or "4 of 23 racks" when the page itself narrowed a complete list. */
export function countText(shown: number, total: number, one: string, many: string): string {
  return shown === total ? `${total} ${total === 1 ? one : many}` : `${shown} of ${total} ${total === 1 ? one : many}`
}

export interface ListColumn { label: string; className?: string }

/** The table of a list with its loading, error and empty states. Children are the table bodies. */
export function ListTable({ label, what, className, columns, query, busy, isEmpty, filtered, onClear, emptyText, noMatchText, children }: {
  label: string; what: string; className: string; columns: ListColumn[]
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }
  /** The rows still answer the previous filters. */
  busy?: boolean
  isEmpty: boolean; filtered: boolean; onClear: () => void
  emptyText: string; noMatchText: string
  children: ReactNode
}) {
  if (query.isError) return <div className="empty" role="alert">{errorText(query.error)} <Button variant="link" onClick={() => void query.refetch()}>Try again</Button></div>
  // An empty answer to the previous filters says nothing about the new ones.
  const loading = query.isPending || (busy && isEmpty)
  if (!loading && isEmpty) return <div className="empty">{filtered ? <>{noMatchText} <Button variant="link" onClick={e => { focusFilters(e.currentTarget); onClear() }}>Clear filters</Button></> : emptyText}</div>
  const head = <TableHeader><TableRow>{columns.map(c => <TableHead key={c.label} scope="col" className={c.className}>{c.label}</TableHead>)}</TableRow></TableHeader>
  if (loading) return <>
    <p className="sr-only" role="status">Loading {what}…</p>
    <Table className={className} aria-hidden="true">{head}
      <TableBody>{Array.from({ length: 6 }, (_, i) => <TableRow key={i}>{columns.map(c => <TableCell key={c.label}><span className="skeleton" /></TableCell>)}</TableRow>)}</TableBody>
    </Table>
  </>
  return <Table className={className} aria-label={label} aria-busy={busy || undefined}>{head}{children}</Table>
}

/** Less used actions of one row. The names say which row, the items stay short. */
export function RowMenu({ of, editLabel = 'Edit', onEdit, onDelete }: { of: string; editLabel?: string; onEdit: () => void; onDelete?: () => void }) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${of}`} title="Actions"><Ellipsis /></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem onSelect={onEdit}><Pencil />{editLabel}</DropdownMenuItem>
      {onDelete && <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>
}
