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

/** Summed server power of one rack over time. */
export function PowerHistory({ rackId, current, title }: { rackId: string; current?: PowerGroup; title: string }) {
  const tz = useDisplayTimezone()
  const [range, setRange] = useState<MetricRange>('24h')
  const q = useQuery({
    queryKey: ['power-history', rackId, range],
    queryFn: () => api.powerHistory({ range, rack_id: rackId }),
    refetchInterval: 60_000,
    // Never show one rack's line under another's name.
    placeholderData: (prev, prevQuery) => prevQuery?.queryKey[1] === rackId ? keepPreviousData(prev) : undefined
  })
  const data = q.data
  const most = Math.max(0, ...(data?.buckets ?? []).map(b => b.servers))
  const partial = data?.buckets.some(b => b.servers < most) ?? false
  return <Section title={title} detail="Sum of BMC readings across servers. Gaps indicate missing data." className="power-section">
    <CardContent className="power-content">
      <div className="power-toolbar">
        <div><strong>{wattsText(current?.watts)}</strong><span>Latest reading</span></div>
        <Tabs value={range} onValueChange={v => setRange(v as MetricRange)}>
          <TabsList aria-label={`${title} range`}>{ranges.map(r => <TabsTrigger key={r.value} value={r.value} aria-label={r.label} title={r.label}>{r.short}</TabsTrigger>)}</TabsList>
        </Tabs>
      </div>
      <QueryState query={q} what="power history" isEmpty={data?.buckets.length === 0} emptyText="No power readings in this range.">
        {data && <div className={q.isPlaceholderData ? 'metric-stale' : undefined}>
          <MetricChart label={title} unit="W" timeZone={tz}
            data={{ ...data, buckets: data.buckets.map(b => ({ start: b.start, count: b.servers, min: b.watts, max: b.watts, avg: b.watts, covered_seconds: data.bucket_seconds })) }}
            partial={b => b.count < most} describe={(b: Bucket) => `${wattsText(b.avg)} (${b.count} ${b.count === 1 ? 'server' : 'servers'} reporting)`} />
          {partial && <p className="field-hint">Dashed line: fewer servers reported than at the busiest point ({most} {most === 1 ? 'server' : 'servers'}), so the total is lower.</p>}
          {data.kwh !== null && <p className="metric-energy">Estimated observed energy: {kwhText(data.kwh)}</p>}
        </div>}
      </QueryState>
      {current && <p className="chart-coverage"><Radio aria-hidden="true" />{coverageText(current)}</p>}
    </CardContent>
  </Section>
}
