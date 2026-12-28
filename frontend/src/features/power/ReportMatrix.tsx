import { Fragment, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Pager } from '@/components/layout/Pager'
import { Status } from '@/components/status/Status'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const PAGE_SIZE = 15
/** Pixels. The parts share the panel equally and never get narrower; seven racks fit beside the sidebar at 1440. */
const PERIOD_WIDTH = 145
const MIN_PART_WIDTH = 48

export interface MatrixColumn {
  id: string; name: string; to?: string; note?: string
  /** Shown above the last part; null when none is set, absent when it does not apply. */
  limit?: string | null
}
export interface MatrixRow { start: string; text: string; in_progress: boolean }

/**
 * A report like a sheet: periods down, one block per rack (or server) across.
 * parts are the columns inside a block. The period stays in view while scrolling.
 */
export function ReportMatrix({ label, columns, parts, rows, lead, cell, scope }: {
  label: string; columns: MatrixColumn[]; parts?: string[]; rows: MatrixRow[]
  /** A fixed first row, such as the highest value of the range. */
  lead?: { text: string; cell: (column: string, part: number) => ReactNode }
  cell: (column: string, start: string, part: number) => ReactNode; scope: string
}) {
  const ids = useId()
  const [at, setAt] = useState({ scope, page: 1 })
  const page = Math.min(at.scope === scope ? at.page : 1, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)))
  const inside = parts ?? ['']
  const cells = (row: string, get: (column: string, part: number) => ReactNode) => columns.flatMap(c => inside.map((p, i) =>
    <TableCell key={`${c.id}/${p}`} headers={parts && [row, `${ids}${c.id}`, ...(c.limit !== undefined && i === inside.length - 1 ? [`${ids}${c.id}limit`] : []), `${ids}${c.id}part${i}`].join(' ')} className={`cell-num${i === 0 ? ' matrix-first' : ''}${parts && i === inside.length - 1 ? ' matrix-total' : ''}`}>{get(c.id, i)}</TableCell>))
  return <div className={`report-matrix${parts ? ' matrix-parts' : ''}`}>
    <div className="table-scroll"><Table aria-label={label} style={parts && { minWidth: PERIOD_WIDTH + columns.length * parts.length * MIN_PART_WIDTH }}>
      {parts && <><colgroup><col style={{ width: PERIOD_WIDTH }} /></colgroup>
        {columns.map(c => <colgroup key={c.id}>{parts.map(p => <col key={p} />)}</colgroup>)}</>}
      <TableHeader>
        <TableRow>
          <TableHead rowSpan={parts ? 2 : 1} scope="col" className="matrix-period">Period</TableHead>
          {columns.map(c => <Fragment key={c.id}>
            <TableHead id={`${ids}${c.id}`} colSpan={inside.length - (c.limit === undefined ? 0 : 1)} scope="colgroup" className="matrix-first matrix-name">
              {c.to ? <Link className="device-link" to={c.to} title={parts && c.name}>{c.name}</Link> : <span title={parts && c.name}>{c.name}</span>}{c.note && <small className="block muted">{c.note}</small>}
            </TableHead>
            {c.limit !== undefined && <TableHead id={`${ids}${c.id}limit`} colSpan={1} scope="col" className="matrix-limit matrix-total">
              {c.limit === null ? <span>No limit<span className="sr-only"> set</span></span> : <><span>Limit</span> <strong>{c.limit}</strong></>}
            </TableHead>}
          </Fragment>)}
        </TableRow>
        {parts && <TableRow>{columns.flatMap(c => parts.map((p, i) => <TableHead key={`${c.id}/${p}`} className={`cell-num${i === 0 ? ' matrix-first' : ''}${i === parts.length - 1 ? ' matrix-total' : ''}`} id={`${ids}${c.id}part${i}`} scope="col">{p}</TableHead>))}</TableRow>}
      </TableHeader>
      <TableBody>
        {lead && <TableRow className="matrix-lead"><TableHead scope="row" id={`${ids}lead`} className="matrix-period">{lead.text}</TableHead>{cells(`${ids}lead`, lead.cell)}</TableRow>}
        {rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(r => <TableRow key={r.start}>
          <TableHead scope="row" id={`${ids}${r.start}`} className="matrix-period">{r.text}{r.in_progress && <span className="block"><Status tone="unknown">In progress</Status></span>}</TableHead>
          {cells(`${ids}${r.start}`, (c, i) => cell(c, r.start, i))}
        </TableRow>)}
      </TableBody>
    </Table></div>
    {rows.length > PAGE_SIZE && <Pager label={`Pages of ${label}`} noun={['period', 'periods']} page={page} size={PAGE_SIZE} total={rows.length} onPage={n => setAt({ scope, page: n })} />}
  </div>
}
