import { useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { connectivityView } from '@/features/bmc/bmc'
import { QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { freshnessView, healthView, MONITOR_REFRESH_MS, NONE, powerView } from './monitoring'

function CollectorLine() {
  const st = useQuery({ queryKey: ['collector-status'], queryFn: () => api.collectorStatus(), refetchInterval: MONITOR_REFRESH_MS })
  if (st.isPending) return null
  if (st.isError) return <p className="field-hint">Status collector tidak dapat dimuat.</p>
  const alive = st.data.heartbeats.filter(h => h.role === 'collector' && h.alive).length
  const lag = Math.round(st.data.lag_seconds)
  return <p className="field-hint" role="status">
    {alive === 0 ? <Status tone="critical">Collector tidak aktif</Status> : <Status tone="healthy">{alive} collector aktif</Status>}
    {' '}{st.data.overdue === 0 ? 'Tidak ada antrean polling yang terlambat.' : `${st.data.overdue} polling terlambat, paling lama ${lag} detik.`}
  </p>
}

/** Monitoring → Kesehatan: one row per monitored device. Stale data is labelled, never shown as current. */
export function HealthPage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const sites = useSites()
  const [site, setSite] = useState('')
  const rows = useInfiniteQuery({
    queryKey: ['monitoring-health', site],
    queryFn: ({ pageParam }) => api.monitoringHealth({ site_id: site || undefined }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    refetchInterval: MONITOR_REFRESH_MS
  })
  const items = rows.data?.pages.flatMap(p => p.items) ?? []
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  return <>
    <div className="page-header">
      <div><h1>Kesehatan</h1><p><span>Daya host, kesehatan host, dan koneksi BMC per perangkat yang dipantau, masing-masing dengan waktu pengamatannya.</span></p></div>
    </div>
    <div className="stack">
      <Section title="Perangkat dipantau" detail="Diperbarui setiap 15 detik selama halaman terbuka.">
        <div className="section-body">
          <CollectorLine />
          {siteOptions.length > 1 && <div className="filters"><SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="Semua site" /></div>}
          <QueryState query={rows} what="kesehatan perangkat" isEmpty={items.length === 0}
            emptyText="Belum ada perangkat yang dipantau. Aktifkan pemantauan dari tab BMC di halaman perangkat.">
            <div className="table-scroll"><Table aria-label="Kesehatan perangkat">
              <TableHeader><TableRow><TableHead>Perangkat</TableHead><TableHead>Site</TableHead><TableHead>Daya host</TableHead><TableHead>Kesehatan host</TableHead><TableHead>Komponen terburuk</TableHead><TableHead>Koneksi BMC</TableHead><TableHead>Kesegaran</TableHead><TableHead>Diamati</TableHead></TableRow></TableHeader>
              <TableBody>{items.map(r => {
                const pw = powerView(r.power), hl = healthView(r.health), wc = healthView(r.worst_component_health)
                const conn = connectivityView(r.connectivity), fr = freshnessView(r.freshness)
                return <TableRow key={r.endpoint_id}>
                  <TableCell><Link className="device-link" to={`/infrastructure/devices/${r.device_id}`}>{r.device_name}</Link></TableCell>
                  <TableCell>{r.site_code}</TableCell>
                  <TableCell>{r.power ? <Status tone={pw.tone}>{pw.label}</Status> : NONE}</TableCell>
                  <TableCell>{r.health ? <Status tone={hl.tone}>{hl.label}</Status> : NONE}</TableCell>
                  <TableCell>{r.worst_component_health ? <Status tone={wc.tone}>{wc.label}</Status> : NONE}</TableCell>
                  <TableCell>{r.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</TableCell>
                  <TableCell><Status tone={fr.tone}>{fr.label}</Status></TableCell>
                  <TableCell>{formatTime(r.observed_at, tz)}</TableCell>
                </TableRow>
              })}</TableBody>
            </Table></div>
            {rows.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={rows.isFetchingNextPage} onClick={() => void rows.fetchNextPage()}>
              {rows.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>}
          </QueryState>
        </div>
      </Section>
    </div>
  </>
}
