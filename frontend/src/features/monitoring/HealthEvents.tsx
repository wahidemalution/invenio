import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { api, type DeviceMonitoring, type Health, type Page } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { categoryLabel, changeLabel, healthView, MONITOR_REFRESH_MS, NONE, powerView, presenceLabel } from './monitoring'

function usePaged<T>(key: string, deviceId: string, load: (id: string, cursor?: string) => Promise<Page<T>>) {
  return useInfiniteQuery({
    queryKey: [key, deviceId],
    queryFn: ({ pageParam }) => load(deviceId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    // New events and transitions arrive with every poll; refresh with the status above.
    refetchInterval: MONITOR_REFRESH_MS
  })
}

function MoreButton({ q }: { q: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown } }) {
  if (!q.hasNextPage) return null
  return <div className="load-more"><Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
    {q.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>
}

function evidence(e: Record<string, unknown> | null | undefined): string {
  if (!e) return NONE
  const parts: string[] = []
  if (typeof e.health === 'string') parts.push(healthView(e.health as Health).label)
  if (typeof e.serial === 'string') parts.push(`SN ${e.serial}`)
  if (typeof e.presence === 'string') parts.push(presenceLabel[e.presence] ?? e.presence)
  return parts.length ? parts.join(' · ') : NONE
}

function EventLog({ deviceId, log }: { deviceId: string; log: DeviceMonitoring['groups'][number] | undefined }) {
  const tz = useDisplayTimezone()
  const [search, setSearch] = useState('')
  const [severity, setSeverity] = useState('')
  const events = usePaged('device-events', deviceId, api.deviceEvents)
  const all = events.data?.pages.flatMap(p => p.items) ?? []
  const term = search.trim().toLowerCase()
  const rows = all.filter(e => (!severity || e.severity === severity) && `${e.message} ${e.message_id ?? ''}`.toLowerCase().includes(term))
  return <Section title="Log event BMC" detail="Dari log sistem BMC; entri yang sama tidak dicatat dua kali. Kejadian lama tidak berarti gangguan masih berlangsung.">
    {log?.completeness === 'unsupported' && <p className="section-body field-hint">Pada pembacaan terakhir BMC tidak menyediakan log event.{all.length > 0 && ' Event di bawah berasal dari pembacaan sebelumnya.'}</p>}
    <QueryState query={events} what="log event" isEmpty={all.length === 0} emptyText="Belum ada event dari BMC.">
      <form className="rack-tools panel-tools" role="search" aria-label="Saring event" onSubmit={e => e.preventDefault()}>
        <Field label="Cari event" type="search" placeholder="Pesan atau kode" value={search} maxLength={100} onChange={e => setSearch(e.target.value)} />
        <SelectField label="Tingkat" value={severity} onChange={e => setSeverity(e.target.value)} placeholder="Semua tingkat"
          options={(['critical', 'warning', 'ok', 'unknown'] as const).map(v => ({ value: v, label: healthView(v).label }))} />
      </form>
      <div className="table-scroll"><Table aria-label="Log event BMC" className="dense">
        <TableHeader><TableRow><TableHead>Waktu kejadian</TableHead><TableHead>Tingkat</TableHead><TableHead>Pesan</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(e => {
          const s = healthView(e.severity)
          return <TableRow key={e.id}>
            <TableCell>{formatTime(e.occurred_at, tz)}</TableCell>
            <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
            <TableCell className="wrap">{e.message}{e.message_id && <small className="block muted mono">{e.message_id}</small>}</TableCell>
          </TableRow>
        })}</TableBody>
      </Table></div>
      {rows.length === 0 && <p className="empty">Tidak ada yang cocok di antara {all.length} event yang dimuat.</p>}
      <p className="rack-foot">{rows.length} dari {all.length} event yang dimuat</p>
      <MoreButton q={events} />
    </QueryState>
  </Section>
}

function PowerLog({ deviceId }: { deviceId: string }) {
  const tz = useDisplayTimezone()
  const power = usePaged('power-transitions', deviceId, api.powerTransitions)
  const rows = power.data?.pages.flatMap(p => p.items) ?? []
  return <Section title="Riwayat daya host" detail="Hanya perubahan di antara dua pembacaan yang masih terbaru. Reboot tidak ditebak dari celah data.">
    <QueryState query={power} what="riwayat daya" isEmpty={rows.length === 0} emptyText="Belum ada perubahan daya yang teramati.">
      <div className="table-scroll"><Table aria-label="Riwayat daya host" className="dense">
        <TableHeader><TableRow><TableHead>Perubahan</TableHead><TableHead>Terakhir terbaca sebelumnya</TableHead><TableHead>Teramati</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(t => <TableRow key={t.id}>
          <TableCell>{powerView(t.from_state).label} ke {powerView(t.to_state).label}</TableCell>
          <TableCell>{formatTime(t.from_observed_at, tz)}</TableCell>
          <TableCell>{formatTime(t.to_observed_at, tz)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
      <MoreButton q={power} />
    </QueryState>
  </Section>
}

function ChangeLog({ deviceId }: { deviceId: string }) {
  const tz = useDisplayTimezone()
  const changes = usePaged('component-changes', deviceId, api.componentChanges)
  const rows = changes.data?.pages.flatMap(p => p.items) ?? []
  return <Section title="Riwayat komponen" detail="Komponen yang muncul, diganti, hilang, atau berubah kesehatannya.">
    <QueryState query={changes} what="riwayat komponen" isEmpty={rows.length === 0} emptyText="Belum ada perubahan komponen.">
      <div className="table-scroll"><Table aria-label="Riwayat komponen" className="dense">
        <TableHeader><TableRow><TableHead>Diamati</TableHead><TableHead>Komponen</TableHead><TableHead>Perubahan</TableHead><TableHead>Sebelum</TableHead><TableHead>Sesudah</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(c => <TableRow key={c.id}>
          <TableCell>{formatTime(c.observed_at, tz)}</TableCell>
          <TableCell>{categoryLabel[c.category]} · <span className="mono">{c.slot_key}</span></TableCell>
          <TableCell>{changeLabel[c.kind]}</TableCell>
          <TableCell className="wrap">{evidence(c.before)}</TableCell>
          <TableCell className="wrap">{evidence(c.after)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
      <MoreButton q={changes} />
    </QueryState>
  </Section>
}

const logs = { events: 'Event BMC', power: 'Daya host', changes: 'Perubahan komponen' }

/** Three histories of one device. Only the open one is loaded. */
export function HealthEvents({ deviceId, log }: { deviceId: string; log: DeviceMonitoring['groups'][number] | undefined }) {
  const [params] = useSearchParams()
  const asked = params.get('log') ?? ''
  const current = Object.hasOwn(logs, asked) ? asked : 'events'
  return <div className="master-detail">
    <nav className="master-nav" aria-label="Jenis riwayat">{Object.entries(logs).map(([key, label]) =>
      <Link key={key} to={`?tab=health&view=events${key === 'events' ? '' : `&log=${key}`}`} replace aria-current={key === current ? 'true' : undefined}><span>{label}</span></Link>)}</nav>
    {current === 'events' ? <EventLog deviceId={deviceId} log={log} /> : current === 'power' ? <PowerLog deviceId={deviceId} /> : <ChangeLog deviceId={deviceId} />}
  </div>
}
