import { useRef, useState, type ReactNode } from 'react'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Table, TableBody, TableHeader, TableRow } from '@/components/ui/table'

const PAGE_SIZE = 15
export type Sorts<T> = { value: string; label: string; order: string; by: (a: T, b: T) => number }[]

/** One card with its own search, order and page over rows that are already complete. scope names the report; another one starts at page 1. */
export function RowsTable<T>({ title, label, detail, rows, sorts, scope, noun, what, tools, head, text: textOf, tie, statuses, children }: {
  title: string; label: string; detail: string; rows: T[]; sorts: Sorts<T>; scope: string; noun: [string, string]; what: string; tools: boolean; head: ReactNode
  /** What the search looks through. */
  text: (row: T) => string; tie: (a: T, b: T) => number
  statuses?: { options: { value: string; label: string }[]; of: (row: T) => string }; children: (row: T) => ReactNode
}) {
  const [text, setText] = useState('')
  const [sort, setSort] = useState('')
  const [status, setStatus] = useState('')
  const [at, setAt] = useState({ scope, page: 1 })
  const top = useRef<HTMLDivElement>(null)
  const first = () => setAt({ scope, page: 1 })
  const order = sorts.find(s => s.value === sort) ?? sorts[0]
  const term = text.trim().toLowerCase()
  const found = rows.filter(r => textOf(r).toLowerCase().includes(term) && (!statuses || !status || statuses.of(r) === status))
    .sort((a, b) => order?.by(a, b) || tie(a, b))
  const page = Math.min(at.scope === scope ? at.page : 1, Math.max(1, Math.ceil(found.length / PAGE_SIZE)))
  return <div ref={top} className="scroll-anchor">
    <Section className="energy-table" title={title} detail={`${detail}, ${order?.order}.`} aside={tools && <div className="table-tools" role="search" aria-label={`Find ${what}`}>
      <Field label={`Search ${what}`} type="search" placeholder={`Search ${noun[1]}`} maxLength={100} value={text} onChange={e => { setText(e.target.value); first() }} />
      {statuses && <SelectField label={`Status of ${what}`} value={status} placeholder="All statuses" onChange={e => { setStatus(e.target.value); first() }} options={statuses.options} />}
      <SelectField label={`Sort ${what}`} value={order?.value} onChange={e => { setSort(e.target.value); first() }} options={sorts} />
    </div>}>
      <div className="table-scroll"><Table aria-label={label}>
        <TableHeader><TableRow>{head}</TableRow></TableHeader>
        <TableBody>{found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(children)}</TableBody>
      </Table></div>
      {found.length === 0 && <p className="empty">No {noun[1]} match your {statuses ? 'search and status' : 'search'}.</p>}
      <Pager label={`Pages of ${what}`} noun={noun} page={page} size={PAGE_SIZE} total={found.length}
        onPage={n => { setAt({ scope, page: n }); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />
    </Section>
  </div>
}
