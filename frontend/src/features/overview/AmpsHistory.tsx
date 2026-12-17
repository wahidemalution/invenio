import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Section } from '@/components/layout/Section'
import { CardContent } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SelectField } from '@/components/form/Controls'
import { QueryState, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { MetricChart } from '@/features/power/MetricChart'
import { ampsText, ranges, sortRacksByAmps, type Bucket, type MetricRange } from '@/features/power/power'
import { useDisplayTimezone } from '@/lib/time'

/**
 * Summed input current over time, for every rack in scope or one rack.
 * Only servers whose BMC reports ampere are counted (ADR-0014).
 */
export function AmpsHistory({ siteId }: { siteId?: string }) {
  const tz = useDisplayTimezone()
  const sites = useSites()
  const [range, setRange] = useState<MetricRange>('24h')
  const [rackId, setRackId] = useState('')
  // Same query as the ampere table above, so the rack list costs no request.
  const power = useQuery({ queryKey: ['power', 'overview', siteId ?? ''], queryFn: () => api.monitoringPower({ site_id: siteId }), refetchInterval: MONITOR_REFRESH_MS })
  const scope = rackId || siteId || ''
  const q = useQuery({
    queryKey: ['current-history', scope, range],
    queryFn: () => api.currentHistory({ range, site_id: siteId, rack_id: rackId || undefined }),
    refetchInterval: 60_000,
    // Never show one rack's line under another's name.
    placeholderData: (prev, prevQuery) => prevQuery?.queryKey[1] === scope ? keepPreviousData(prev) : undefined
  })
  const siteCode = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const rackOptions = sortRacksByAmps(power.data?.racks ?? []).filter(r => r.id !== null)
    .map(r => ({ value: r.id as string, label: siteCode.has(r.site_id) ? `${siteCode.get(r.site_id)} · ${r.name}` : r.name }))
  const data = q.data
  const most = Math.max(0, ...(data?.buckets ?? []).map(b => b.servers))
  const partial = data?.buckets.some(b => b.servers < most) ?? false
  return <Section title="Ampere dari waktu ke waktu" detail="Jumlah arus input yang dilaporkan BMC. Celah berarti tidak ada data." className="power-section"
    to="/monitoring/power" action="Daya & Termal">
    <CardContent className="power-content">
      <div className="power-toolbar">
        <SelectField label="Rack di grafik" value={rackId} onChange={e => setRackId(e.target.value)} options={rackOptions} placeholder="Semua rack" />
        <Tabs value={range} onValueChange={v => setRange(v as MetricRange)}>
          <TabsList aria-label="Rentang grafik ampere">{ranges.map(r => <TabsTrigger key={r.value} value={r.value} aria-label={r.label} title={r.label}>{r.short}</TabsTrigger>)}</TabsList>
        </Tabs>
      </div>
      <QueryState query={q} what="riwayat arus" isEmpty={data?.buckets.length === 0} emptyText="Belum ada pembacaan arus pada rentang ini.">
        {data && <div className={q.isPlaceholderData ? 'metric-stale' : undefined}>
          <MetricChart label="ampere" unit="A" timeZone={tz}
            data={{ ...data, buckets: data.buckets.map(b => ({ start: b.start, count: b.servers, min: b.amps, max: b.amps, avg: b.amps, covered_seconds: data.bucket_seconds })) }}
            partial={b => b.count < most} describe={(b: Bucket) => `${ampsText(b.avg)} (${b.count} server terbaca)`} />
          {partial && <p className="field-hint">Garis putus-putus: lebih sedikit server terbaca daripada saat terbanyak ({most} server), jadi totalnya lebih rendah.</p>}
        </div>}
      </QueryState>
    </CardContent>
  </Section>
}
