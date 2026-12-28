import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query'
import type { DeviceHistoryEntry, Page } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { lifecycleLabel } from './elevation'
import { orNone } from './shared'

// Migration 00022 records the old `maintenance` value as the starting point.
const statusWord = (v: string | null) => v === null ? orNone(null) : lifecycleLabel[v] ?? (v === 'maintenance' ? 'Maintenance' : v)

const causeNote: Partial<Record<DeviceHistoryEntry['cause'], string>> = {
  install: ' (installed in a rack)', release: ' (released from rack)', migration: ' (status rules updated)'
}

/** One sentence per recorded change (ADR-0017). */
export function deviceChangeText(e: Pick<DeviceHistoryEntry, 'field' | 'from_value' | 'to_value' | 'cause'>): string {
  let text: string
  if (e.field === 'hostname') {
    if (e.from_value === null) text = `Hostname set to ${orNone(e.to_value)}`
    else if (e.to_value === null) text = `Hostname ${e.from_value} removed`
    else text = `Hostname changed from ${e.from_value} to ${e.to_value}`
  } else if (e.field === 'status') text = `Status changed from ${statusWord(e.from_value)} to ${statusWord(e.to_value)}`
  else text = `Site changed from ${orNone(e.from_value)} to ${orNone(e.to_value)}`
  return text + (causeNote[e.cause] ?? '')
}

/** Cursor-paged hostname, status and site changes of one device, newest first. */
export function DeviceChangeHistory({ query }: { query: UseInfiniteQueryResult<InfiniteData<Page<DeviceHistoryEntry>>> }) {
  const tz = useDisplayTimezone()
  const rows = query.data?.pages.flatMap(p => p.items) ?? []
  if (query.isPending) return <p className="empty" role="status">Loading device history…</p>
  if (query.isError) return <div className="empty" role="alert">{errorText(query.error)} <Button variant="link" onClick={() => void query.refetch()}>Try again</Button></div>
  if (!rows.length) return <p className="empty">No changes recorded yet.</p>
  return <>
    <Table aria-label="Device history">
      <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Change</TableHead><TableHead>Reason</TableHead><TableHead>By</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(e => <TableRow key={e.id}>
        <TableCell className="nowrap">{formatTime(e.occurred_at, tz)}</TableCell>
        <TableCell className="wrap">{deviceChangeText(e)}</TableCell>
        <TableCell className="wrap">{orNone(e.reason)}</TableCell>
        <TableCell>{orNone(e.actor_name)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {query.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
      {query.isFetchingNextPage ? 'Loading…' : 'Load older changes'}</Button></div>}
  </>
}
