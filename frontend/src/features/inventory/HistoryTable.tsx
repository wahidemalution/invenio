import type { UseInfiniteQueryResult, InfiniteData } from '@tanstack/react-query'
import type { Page, PlacementHistoryEntry } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { faceLabel, unitRange } from './elevation'
import { orNone } from './shared'

const kindLabel: Record<string, string> = { place: 'Dipasang', move: 'Dipindahkan', release: 'Dilepas' }

function where(rack: string | null, start: number | null, size: number | null, face: string | null) {
  if (rack === null || start === null || size === null) return orNone(null)
  return `${rack}, ${unitRange(start, size)}${face ? `, ${faceLabel[face]?.split(' ')[0] ?? face}` : ''}`
}

export function historyRow(e: PlacementHistoryEntry) {
  return {
    kind: kindLabel[e.kind] ?? e.kind,
    from: where(e.from_rack_code, e.from_start_u, e.from_height_u, e.from_face),
    to: where(e.to_rack_code, e.to_start_u, e.to_height_u, e.to_face)
  }
}

/** Cursor-paged placement history. Shown on both the rack and the device screens. */
export function HistoryTable({ query, label, showDevice }: { query: UseInfiniteQueryResult<InfiniteData<Page<PlacementHistoryEntry>>>; label: string; showDevice: boolean }) {
  const tz = useDisplayTimezone()
  const rows = query.data?.pages.flatMap(p => p.items) ?? []
  if (query.isPending) return <p className="empty" role="status">Memuat riwayat…</p>
  if (query.isError) return <div className="empty" role="alert">{errorText(query.error)} <Button variant="link" onClick={() => void query.refetch()}>Coba lagi</Button></div>
  if (!rows.length) return <p className="empty">Belum ada riwayat penempatan.</p>
  return <>
    <Table aria-label={label}>
      <TableHeader><TableRow>
        <TableHead>Waktu</TableHead>{showDevice && <TableHead>Perangkat</TableHead>}<TableHead>Aksi</TableHead><TableHead>Dari</TableHead><TableHead>Ke</TableHead><TableHead>Alasan</TableHead><TableHead>Oleh</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(e => {
        const h = historyRow(e)
        return <TableRow key={e.id}>
          <TableCell className="nowrap">{formatTime(e.occurred_at, tz)}</TableCell>
          {showDevice && <TableCell>{orNone(e.device_name)}</TableCell>}
          <TableCell>{h.kind}</TableCell><TableCell>{h.from}</TableCell><TableCell>{h.to}</TableCell>
          <TableCell className="wrap">{e.reason}</TableCell><TableCell>{orNone(e.actor_username)}</TableCell>
        </TableRow>
      })}</TableBody>
    </Table>
    {query.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
      {query.isFetchingNextPage ? 'Memuat…' : 'Muat riwayat lebih lama'}</Button></div>}
  </>
}
