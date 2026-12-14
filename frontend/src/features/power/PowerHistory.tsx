import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Radio } from 'lucide-react'
import { api, type PowerGroup } from '@/api/client'
import { Section } from '@/components/layout/Section'
import { CardContent } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { QueryState } from '@/features/inventory/shared'
import { useDisplayTimezone } from '@/lib/time'
import { kwhText } from './energy'
import { MetricChart } from './MetricChart'
import { coverageText, ranges, wattsText, type Bucket, type MetricRange } from './power'

/** Summed server power over time for all sites, one site or one rack. */
export function PowerHistory({ siteId, rackId, current, title = 'Daya server', link = true }: {
  siteId?: string; rackId?: string; current?: PowerGroup; title?: string; link?: boolean
}) {
  const tz = useDisplayTimezone()
  const [range, setRange] = useState<MetricRange>('24h')
  const scope = rackId ?? siteId ?? ''
  const q = useQuery({
    queryKey: ['power-history', scope, range],
    queryFn: () => api.powerHistory({ range, site_id: siteId, rack_id: rackId }),
    refetchInterval: 60_000,
    // Never show one scope's line under another's name.
    placeholderData: (prev, prevQuery) => prevQuery?.queryKey[1] === scope ? keepPreviousData(prev) : undefined
  })
  const data = q.data
  const most = Math.max(0, ...(data?.buckets ?? []).map(b => b.servers))
  const partial = data?.buckets.some(b => b.servers < most) ?? false
  return <Section title={title} detail="Jumlah pembacaan BMC semua server. Celah berarti tidak ada data." className="power-section"
    {...(link ? { to: '/monitoring/energy', action: 'Laporan energi' } : {})}>
    <CardContent className="power-content">
      <div className="power-toolbar">
        <div><strong>{wattsText(current?.watts)}</strong><span>Pembacaan terakhir</span></div>
        <Tabs value={range} onValueChange={v => setRange(v as MetricRange)}>
          <TabsList aria-label={`Rentang ${title.toLowerCase()}`}>{ranges.map(r => <TabsTrigger key={r.value} value={r.value} aria-label={r.label} title={r.label}>{r.short}</TabsTrigger>)}</TabsList>
        </Tabs>
      </div>
      <QueryState query={q} what="riwayat daya" isEmpty={data?.buckets.length === 0} emptyText="Belum ada pembacaan daya pada rentang ini.">
        {data && <div className={q.isPlaceholderData ? 'metric-stale' : undefined}>
          <MetricChart label={title.toLowerCase()} unit="W" timeZone={tz}
            data={{ ...data, buckets: data.buckets.map(b => ({ start: b.start, count: b.servers, min: b.watts, max: b.watts, avg: b.watts, covered_seconds: data.bucket_seconds })) }}
            partial={b => b.count < most} describe={(b: Bucket) => `${wattsText(b.avg)} (${b.count} server terbaca)`} />
          {partial && <p className="field-hint">Garis putus-putus: lebih sedikit server terbaca daripada saat terbanyak ({most} server), jadi totalnya lebih rendah.</p>}
          {data.kwh !== null && <p className="metric-energy">Perkiraan energi yang terbaca: {kwhText(data.kwh)}</p>}
        </div>}
      </QueryState>
      {current && <p className="chart-coverage"><Radio aria-hidden="true" />{coverageText(current)}</p>}
    </CardContent>
  </Section>
}
