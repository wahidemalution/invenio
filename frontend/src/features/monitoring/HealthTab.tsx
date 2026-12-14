import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type ComponentGroups, type Device, type DeviceMonitoring, type HardwareComponent, type Health, type Page } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { connectivityView } from '@/features/bmc/bmc'
import { QueryState, usePermission } from '@/features/inventory/shared'
import { MetricHistory } from '@/features/power/MetricHistory'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import {
  categoryLabel, changeLabel, completenessLabel, formatCapacity, formatReading, freshnessView, groupLabel, healthView,
  MONITOR_REFRESH_MS, NONE, pollErrorText, powerView, presenceLabel, readingLabel, roleLabel
} from './monitoring'

function StatusFacts({ m, tz }: { m: DeviceMonitoring; tz: string }) {
  const pw = powerView(m.host.power)
  const hl = healthView(m.host.health)
  const conn = connectivityView(m.connectivity)
  const fr = freshnessView(m.host.freshness)
  return <dl className="facts" aria-label="Status perangkat" role="list">
    <div role="listitem"><dt>Daya host</dt><dd>{m.host.power ? <Status tone={pw.tone}>{pw.label}</Status> : NONE}</dd></div>
    <div role="listitem"><dt>Kesehatan host</dt><dd>{m.host.health ? <Status tone={hl.tone}>{hl.label}</Status> : NONE}</dd></div>
    <div role="listitem"><dt>Koneksi BMC</dt><dd>{m.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</dd></div>
    <div role="listitem"><dt>Kesegaran data</dt><dd><Status tone={fr.tone}>{fr.label}</Status></dd></div>
    <div role="listitem"><dt>Diamati</dt><dd>{formatTime(m.host.observed_at, tz)}</dd></div>
    {m.paused_until && <div role="listitem"><dt>Pemantauan dijeda hingga</dt><dd>{formatTime(m.paused_until, tz)}</dd></div>}
  </dl>
}

function Readings({ m, tz }: { m: DeviceMonitoring; tz: string }) {
  if (m.readings.length === 0) return <p className="empty">Belum ada pembacaan sensor.</p>
  return <div className="table-scroll"><Table aria-label="Pembacaan sensor">
    <TableHeader><TableRow><TableHead>Sensor</TableHead><TableHead>Peran</TableHead><TableHead>Nilai</TableHead><TableHead>Kualitas</TableHead><TableHead>Diamati</TableHead><TableHead>Kesegaran</TableHead></TableRow></TableHeader>
    <TableBody>{m.readings.map(r => {
      const fr = freshnessView(r.freshness)
      return <TableRow key={r.key + '/' + r.scope}>
        <TableCell>{readingLabel[r.key] ?? r.key}{r.scope && <> · <span className="mono">{r.scope}</span></>}</TableCell>
        <TableCell>{r.role ? roleLabel[r.role] : NONE}</TableCell>
        <TableCell className="mono">{formatReading(r.value, r.unit)}</TableCell>
        <TableCell>{r.quality === 'ok' ? 'Valid' : <Status tone="warning">Tidak valid</Status>}</TableCell>
        <TableCell>{formatTime(r.sample_at, tz)}</TableCell>
        <TableCell><Status tone={fr.tone}>{fr.label}</Status></TableCell>
      </TableRow>
    })}</TableBody>
  </Table></div>
}

function Groups({ m, tz }: { m: DeviceMonitoring; tz: string }) {
  return <div className="table-scroll"><Table aria-label="Grup pemantauan">
    <TableHeader><TableRow><TableHead>Grup</TableHead><TableHead>Kesegaran</TableHead><TableHead>Hasil terakhir</TableHead><TableHead>Terakhir berhasil</TableHead><TableHead>Keterangan</TableHead></TableRow></TableHeader>
    <TableBody>{m.groups.map(g => {
      const fr = freshnessView(g.freshness)
      return <TableRow key={g.group}>
        <TableCell>{groupLabel[g.group]}</TableCell>
        <TableCell><Status tone={fr.tone}>{fr.label}</Status></TableCell>
        <TableCell>{g.completeness ? completenessLabel[g.completeness] : NONE}</TableCell>
        <TableCell>{formatTime(g.last_success_at, tz)}</TableCell>
        <TableCell className="wrap">{g.error_code ? (pollErrorText[g.error_code] ?? g.error_code) : NONE}</TableCell>
      </TableRow>
    })}</TableBody>
  </Table></div>
}

function spec(c: HardwareComponent): string {
  const parts = [c.capacity_mib != null ? formatCapacity(c.capacity_mib) : null, c.model, c.serial ? `SN ${c.serial}` : null].filter(Boolean)
  return parts.length ? parts.join(' · ') : NONE
}

function ComponentState({ c }: { c: HardwareComponent }) {
  if (c.suspected_missing) return <Status tone="warning">Diduga hilang</Status>
  if (c.presence !== 'present') return <>{presenceLabel[c.presence]}</>
  return null
}

function Components({ data, tz }: { data: ComponentGroups; tz: string }) {
  return <>
    {data.completeness === 'partial' && <p className="device-notice" role="status">Inventaris terakhir hanya terbaca sebagian. Komponen yang tidak terbaca tetap ditampilkan dengan nilai terakhirnya dan tidak dianggap hilang.</p>}
    <div className="hardware-grid">
      {data.groups.map(g => <Section key={g.category} title={categoryLabel[g.category] ?? g.category} detail={`Diamati ${formatTime(data.observed_at, tz)}`}>
        <div className="table-scroll"><Table aria-label={categoryLabel[g.category] ?? g.category}>
          <TableHeader><TableRow><TableHead>Komponen</TableHead><TableHead>Spesifikasi</TableHead><TableHead>Kesehatan</TableHead><TableHead>Keberadaan</TableHead></TableRow></TableHeader>
          <TableBody>{g.items.map(c => {
            const h = healthView(c.health)
            return <TableRow key={c.id}>
              <TableCell><span className="mono">{c.slot_key}</span></TableCell>
              <TableCell className="wrap">{spec(c)}</TableCell>
              <TableCell><Status tone={h.tone}>{h.label}</Status></TableCell>
              <TableCell><ComponentState c={c} /></TableCell>
            </TableRow>
          })}</TableBody>
        </Table></div>
      </Section>)}
    </div>
  </>
}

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
  return <div className="form-actions"><Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
    {q.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>
}

function History({ deviceId, tz }: { deviceId: string; tz: string }) {
  const events = usePaged('device-events', deviceId, api.deviceEvents)
  const power = usePaged('power-transitions', deviceId, api.powerTransitions)
  const changes = usePaged('component-changes', deviceId, api.componentChanges)
  const ev = events.data?.pages.flatMap(p => p.items) ?? []
  const pw = power.data?.pages.flatMap(p => p.items) ?? []
  const ch = changes.data?.pages.flatMap(p => p.items) ?? []
  return <>
    <Section title="Log event BMC" detail="Dari log sistem BMC; entri yang sama tidak dicatat dua kali.">
      <div className="section-body"><QueryState query={events} what="log event" isEmpty={ev.length === 0} emptyText="Belum ada event dari BMC.">
        <div className="table-scroll"><Table aria-label="Log event BMC">
          <TableHeader><TableRow><TableHead>Waktu kejadian</TableHead><TableHead>Tingkat</TableHead><TableHead>Pesan</TableHead></TableRow></TableHeader>
          <TableBody>{ev.map(e => {
            const s = healthView(e.severity)
            return <TableRow key={e.id}>
              <TableCell>{formatTime(e.occurred_at, tz)}</TableCell>
              <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
              <TableCell className="wrap">{e.message}{e.message_id && <small className="block muted mono">{e.message_id}</small>}</TableCell>
            </TableRow>
          })}</TableBody>
        </Table></div>
        <MoreButton q={events} />
      </QueryState></div>
    </Section>
    <Section title="Riwayat daya host" detail="Hanya perubahan di antara dua pembacaan yang masih terbaru. Reboot tidak ditebak dari celah data.">
      <div className="section-body"><QueryState query={power} what="riwayat daya" isEmpty={pw.length === 0} emptyText="Belum ada perubahan daya yang teramati.">
        <div className="table-scroll"><Table aria-label="Riwayat daya host">
          <TableHeader><TableRow><TableHead>Perubahan</TableHead><TableHead>Terakhir terbaca sebelumnya</TableHead><TableHead>Teramati</TableHead></TableRow></TableHeader>
          <TableBody>{pw.map(t => <TableRow key={t.id}>
            <TableCell>{powerView(t.from_state).label} ke {powerView(t.to_state).label}</TableCell>
            <TableCell>{formatTime(t.from_observed_at, tz)}</TableCell>
            <TableCell>{formatTime(t.to_observed_at, tz)}</TableCell>
          </TableRow>)}</TableBody>
        </Table></div>
        <MoreButton q={power} />
      </QueryState></div>
    </Section>
    <Section title="Riwayat komponen">
      <div className="section-body"><QueryState query={changes} what="riwayat komponen" isEmpty={ch.length === 0} emptyText="Belum ada perubahan komponen.">
        <div className="table-scroll"><Table aria-label="Riwayat komponen">
          <TableHeader><TableRow><TableHead>Diamati</TableHead><TableHead>Komponen</TableHead><TableHead>Perubahan</TableHead><TableHead>Sebelum</TableHead><TableHead>Sesudah</TableHead></TableRow></TableHeader>
          <TableBody>{ch.map(c => <TableRow key={c.id}>
            <TableCell>{formatTime(c.observed_at, tz)}</TableCell>
            <TableCell>{categoryLabel[c.category]} · <span className="mono">{c.slot_key}</span></TableCell>
            <TableCell>{changeLabel[c.kind]}</TableCell>
            <TableCell className="wrap">{evidence(c.before)}</TableCell>
            <TableCell className="wrap">{evidence(c.after)}</TableCell>
          </TableRow>)}</TableBody>
        </Table></div>
        <MoreButton q={changes} />
      </QueryState></div>
    </Section>
  </>
}

function evidence(e: Record<string, unknown> | null | undefined): string {
  if (!e) return NONE
  const parts: string[] = []
  if (typeof e.health === 'string') parts.push(healthView(e.health as Health).label)
  if (typeof e.serial === 'string') parts.push(`SN ${e.serial}`)
  if (typeof e.presence === 'string') parts.push(presenceLabel[e.presence] ?? e.presence)
  return parts.length ? parts.join(' · ') : NONE
}

/** Device → Kesehatan: host power, host health and BMC connectivity as separate axes, each with its observation time. */
export function HealthTab({ device }: { device: Device }) {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const client = useQueryClient()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mon = useQuery({ queryKey: ['device-monitoring', device.id], queryFn: () => api.deviceMonitoring(device.id), refetchInterval: MONITOR_REFRESH_MS })
  const comps = useQuery({ queryKey: ['device-components', device.id], queryFn: () => api.deviceComponents(device.id), refetchInterval: MONITOR_REFRESH_MS,
    enabled: !!mon.data?.endpoint_id })
  const sync = useMutation({
    mutationFn: () => api.syncDeviceMonitoring(device.id),
    onSuccess: () => { setNotice('Permintaan terkirim. Collector membaca ulang perangkat ini dalam beberapa detik.'); void client.invalidateQueries({ queryKey: ['device-monitoring', device.id] }) },
    onError: err => setError(errorText(err))
  })
  const m = mon.data
  const monitored = !!m?.endpoint_id && m.monitoring_enabled
  const canSync = monitored && perm.can('monitoring.sync', device.site_id)
  return <div className="device-detail">
    <Section title="Status perangkat" detail="Daya host, kesehatan host, dan koneksi BMC adalah tiga hal terpisah. Halaman diperbarui setiap 15 detik.">
      <div className="section-body">
        <QueryState query={mon} what="status pemantauan" isEmpty={false} emptyText="">
          {m && <>
            {!monitored && <p className="empty">{m.endpoint_id ? 'Perangkat ini belum dipantau. Aktifkan pemantauan di tab BMC.' : 'Perangkat ini belum dipantau karena belum punya BMC. Daftarkan BMC di tab BMC.'}</p>}
            <StatusFacts m={m} tz={tz} />
            {canSync && <div className="form-actions panel-actions">
              <Button variant="outline" disabled={sync.isPending} onClick={() => { setError(''); setNotice(''); sync.mutate() }}>Sinkronkan sekarang</Button>
            </div>}
            {notice && <p className="field-hint" role="status">{notice}</p>}
            <FormError>{error}</FormError>
          </>}
        </QueryState>
      </div>
    </Section>
    {m && m.host.freshness === 'stale' && <p className="device-notice" role="status">Data basi. Nilai di bawah berasal dari pembacaan terakhir pada {formatTime(m.host.observed_at, tz)}.</p>}
    {m && m.endpoint_id && <>
      <Section title="Pembacaan sensor" detail="Nilai yang tidak dilaporkan BMC ditampilkan sebagai —, bukan 0."><div className="section-body"><Readings m={m} tz={tz} /></div></Section>
      <MetricHistory deviceId={device.id} />
      <Section title="Grup pemantauan"><div className="section-body"><Groups m={m} tz={tz} /></div></Section>
      <QueryState query={comps} what="komponen" isEmpty={!comps.data?.groups.length} emptyText="Belum ada inventaris komponen dari BMC.">
        {comps.data && <Components data={comps.data} tz={tz} />}
      </QueryState>
      <History deviceId={device.id} tz={tz} />
    </>}
  </div>
}
