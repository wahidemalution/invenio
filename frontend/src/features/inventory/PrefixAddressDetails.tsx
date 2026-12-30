import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { api, type IpAddress, type Prefix, type PrefixUtilization } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatBig, formatPercent, ipamStatusLabel, ipamStatusTone } from './ipam'
import { orNone } from './shared'

function Big({ value }: { value: string }) {
  const b = formatBig(value)
  return <>{b.exact}{b.compact && <small className="muted"> ({b.compact})</small>}</>
}

/** Counts are decimal strings, because IPv6 sizes exceed what a number holds exactly. */
const whole = (v: string | null | undefined) => v && /^\d+$/.test(v) ? BigInt(v) : null

/** Shares of the usable addresses in percent; null unless the counts add up to them. */
function shares(d: PrefixUtilization) {
  const used = whole(d.used), reserved = whole(d.reserved), available = whole(d.available), usable = whole(d.usable)
  if (used === null || reserved === null || available === null || !usable || used + reserved + available !== usable) return null
  const pct = (n: bigint) => Number(n * 10_000_000n / usable) / 100_000
  return { used: pct(used), reserved: pct(reserved) }
}

function Headline({ data }: { data: PrefixUtilization }) {
  const used = whole(data.used), reserved = whole(data.reserved), usable = whole(data.usable)
  if (used === null || reserved === null || usable === null) return <p>Utilization unavailable</p>
  if (usable === 0n) return <p>No usable addresses</p>
  return <p><Big value={String(used + reserved)} /> of <Big value={data.usable} /> usable addresses</p>
}

/** What is occupied in one prefix. Loaded only when the user opens it, never for the whole list. */
export function AddressUtilization({ data }: { data: PrefixUtilization }) {
  const bar = shares(data)
  const usable = whole(data.usable)
  const text = (v: string) => formatBig(v).exact
  return <div className="util-summary">
    <div className="util-head">
      <div><h3>Address utilization</h3><Headline data={data} /></div>
      {data.used_percent !== null && <p title="Occupied includes used and reserved addresses."><strong>{formatPercent(data.used_percent)}</strong> <span className="muted">occupied</span></p>}
    </div>
    {bar && <div className="util-bar" role="img" aria-label={`${text(data.used)} used, ${text(data.reserved)} reserved, ${text(data.available)} available of ${text(data.usable)} usable addresses`}>
      <i className="used" style={{ width: `${bar.used}%` }} /><i className="reserved" style={{ width: `${bar.reserved}%` }} />
    </div>}
    {!bar && !!usable && <p className="muted">The reported counts do not add up to the usable addresses, so no bar is shown.</p>}
    <dl className="util-legend">
      {([['used', 'Used', data.used], ['reserved', 'Reserved', data.reserved], ['available', 'Available', data.available]] as const).map(([key, label, v]) =>
        <div key={key}><i className={key} aria-hidden="true" /><dt>{label}</dt><dd><Big value={v} /></dd></div>)}
    </dl>
    <dl className="util-meta">
      {([['Prefix size', data.size], ['Usable', data.usable], ['Excluded', data.excluded]] as const).map(([label, v]) => <div key={label}><dt>{label}</dt><dd><Big value={v} /></dd></div>)}
    </dl>
    {!data.leaf && <p className="field-hint">Parent prefix: its address space is represented by {data.child_count} {data.child_count === 1 ? 'child prefix' : 'child prefixes'} covering <Big value={data.child_covered} /> addresses. This count is not deducted again, and addresses are allocated from child prefixes.</p>}
  </div>
}

function Failed({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return <div className="empty" role="alert">{errorText(query.error)} <Button variant="link" onClick={() => void query.refetch()}>Try again</Button></div>
}

/** The inset section under a prefix: its utilization and the addresses recorded in it with their device (ADR-0014, ADR-0024). */
export function PrefixAddressDetails({ prefix, writable, onAdd, onEdit }: { prefix: Prefix; writable: boolean; onAdd: () => void; onEdit: (a: IpAddress) => void }) {
  const util = useQuery({ queryKey: ['prefix-util', prefix.id], queryFn: () => api.utilization(prefix.id) })
  const list = useInfiniteQuery({
    queryKey: ['addresses', 'prefix', prefix.id],
    queryFn: ({ pageParam }) => api.addresses({ prefix_id: prefix.id }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const items = list.data?.pages.flatMap(p => p.items) ?? []
  const columns = ['IP address', 'Device', 'Status', 'Description', ...(writable ? ['Actions'] : [])]
  const table = (body: ReactNode, loading = false) => <Table className="ip-table" aria-label={loading ? undefined : `IP addresses in ${prefix.network}`} aria-hidden={loading || undefined}>
    <TableHeader><TableRow>{columns.map(c => <TableHead key={c} scope="col" className={c === 'Actions' ? 'cell-action' : undefined}>{c}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{body}</TableBody>
  </Table>

  return <section className="nested-box prefix-details" aria-label={`Address details for ${prefix.network}`}>
    {util.isError ? <Failed query={util} />
      : util.data ? <AddressUtilization data={util.data} />
      : <div className="util-summary"><p className="sr-only" role="status">Loading utilization…</p>{[1, 2, 3, 4].map(n => <span key={n} className="skeleton" />)}</div>}
    <div className="ip-head">
      <h3>IP addresses</h3>{list.data && !list.hasNextPage && <span className="muted">({items.length})</span>}
      {writable && <Button size="sm" variant="outline" aria-label={`Add IP to ${prefix.network}`} onClick={onAdd}>Add IP</Button>}
    </div>
    {list.isPending ? <><p className="sr-only" role="status">Loading IP addresses…</p>
      {table([1, 2, 3].map(n => <TableRow key={n}>{columns.map(c => <TableCell key={c}><span className="skeleton" /></TableCell>)}</TableRow>), true)}</>
      : list.isError && !items.length ? <Failed query={list} />
      : !items.length ? <p className="empty">No IP addresses yet.</p>
      : table(items.map(a => <TableRow key={a.id}>
        <TableCell className="mono wrap">{a.address}</TableCell>
        <TableCell className="wrap">{a.device_id
          ? <><Link className="device-link" to={`/infrastructure/devices/${a.device_id}`}>{a.device_name}</Link>{a.interface_name && <small className="block muted">{a.interface_name}</small>}</>
          : <span className="muted">Not assigned to a device</span>}</TableCell>
        <TableCell><Status tone={ipamStatusTone[a.status]}>{ipamStatusLabel[a.status]}</Status></TableCell>
        <TableCell className="wrap">{orNone(a.description)}</TableCell>
        {writable && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Edit ${a.address}`} onClick={() => onEdit(a)}>Edit</Button></TableCell>}
      </TableRow>))}
    {list.hasNextPage && <div className="ip-foot">
      {/* The prefix knows how many addresses belong to it; it can lag behind the list for a moment. */}
      <p role="status">Showing the first {items.length}{prefix.address_count > items.length ? ` of ${prefix.address_count}` : ''} IP addresses</p>
      <Link to={`/ipam/addresses?prefix_id=${prefix.id}`}>View all IPs in {prefix.network}</Link>
      <Button size="sm" variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? 'Loading…' : 'Load more IP addresses'}</Button>
      {list.isFetchNextPageError && <p className="form-error" role="alert">{errorText(list.error)}</p>}
    </div>}
  </section>
}
