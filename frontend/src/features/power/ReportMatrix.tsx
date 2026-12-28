import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const PAGE_SIZE = 15

export interface MatrixColumn { id: string; name: string; to?: string; note?: string }
export interface MatrixRow { start: string; text: string; in_progress: boolean }

/**
 * A report like a sheet: periods down, one block per rack (or server) across.
 * parts are the columns inside a block. The period stays in view while scrolling.
 */
export function ReportMatrix({ title, label, detail, columns, parts, rows, lead, cell, scope }: {
  title: string; label: string; detail: string; columns: MatrixColumn[]; parts?: string[]; rows: MatrixRow[]
  /** A fixed first row, such as the highest value of the range. */
  lead?: { text: string; cell: (column: string, part: number) => ReactNode }
  cell: (column: string, start: string, part: number) => ReactNode; scope: string
}) {
  const [at, setAt] = useState({ scope, page: 1 })
  const page = Math.min(at.scope === scope ? at.page : 1, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)))
  const inside = parts ?? ['']
  const cells = (get: (column: string, part: number) => ReactNode) => columns.flatMap(c => inside.map((p, i) =>
    <TableCell key={`${c.id}/${p}`} className={`mono cell-num${i === 0 ? ' matrix-first' : ''}${parts && i === inside.length - 1 ? ' matrix-total' : ''}`}>{get(c.id, i)}</TableCell>))
  return <Section className="report-matrix" title={title} detail={detail}>
    <div className="table-scroll"><Table aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead rowSpan={parts ? 2 : 1} className="matrix-period">Period</TableHead>
          {columns.map(c => <TableHead key={c.id} colSpan={inside.length} scope="colgroup" className="matrix-first matrix-name">
            {c.to ? <Link className="device-link" to={c.to}>{c.name}</Link> : c.name}{c.note && <small className="block muted">{c.note}</small>}
          </TableHead>)}
        </TableRow>
        {parts && <TableRow>{columns.flatMap(c => parts.map((p, i) => <TableHead key={`${c.id}/${p}`} className={`cell-num${i === 0 ? ' matrix-first' : ''}`}>{p}</TableHead>))}</TableRow>}
      </TableHeader>
      <TableBody>
        {lead && <TableRow className="matrix-lead"><TableHead scope="row" className="matrix-period">{lead.text}</TableHead>{cells(lead.cell)}</TableRow>}
        {rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(r => <TableRow key={r.start}>
          <TableHead scope="row" className="matrix-period">{r.text}{r.in_progress && <span className="block"><Status tone="unknown">In progress</Status></span>}</TableHead>
          {cells((c, i) => cell(c, r.start, i))}
        </TableRow>)}
      </TableBody>
    </Table></div>
    {rows.length > PAGE_SIZE && <Pager label={`Pages of ${label}`} noun={['period', 'periods']} page={page} size={PAGE_SIZE} total={rows.length} onPage={n => setAt({ scope, page: n })} />}
  </Section>
}
