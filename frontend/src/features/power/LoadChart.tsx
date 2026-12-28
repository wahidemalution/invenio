import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Section } from '@/components/layout/Section'
import { QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { MetricChart } from './MetricChart'
import { ampsFixed, ranges, summarize, wattsText, type MetricRange } from './power'
import { Segmented } from './Segmented'

export type Load = 'current' | 'power'
const loads = [{ value: 'current', label: 'Current (A)' }, { value: 'power', label: 'Power (W)' }] as const

/** Ampere or watts of the chosen racks over time, with the average and the highest beside it (ADR-0023). */
export function LoadChart({ siteId, rackId, range, scope, load, onLoad }: {
  siteId?: string; rackId?: string; range: MetricRange; scope: string; load: Load; onLoad: (load: Load) => void
}) {
  const tz = useDisplayTimezone()
  const text = load === 'current' ? ampsFixed : wattsText
  const where = `${load}/${rackId ?? siteId ?? ''}`
  const q = useQuery({
    queryKey: ['load-history', where, range],
    queryFn: async () => {
      const f = { range, site_id: siteId, rack_id: rackId }
      const h = load === 'current' ? await api.currentHistory(f).then(d => ({ ...d, points: d.buckets.map(b => ({ ...b, value: b.amps })) }))
        : await api.powerHistory(f).then(d => ({ ...d, points: d.buckets.map(b => ({ ...b, value: b.watts })) }))
      return { from: h.from, to: h.to, resolution: h.resolution, bucket_seconds: h.bucket_seconds,
        buckets: h.points.map(b => ({ start: b.start, count: b.servers, min: b.value, max: b.value, avg: b.value, covered_seconds: h.bucket_seconds })) }
    },
    refetchInterval: 60_000,
    // Never show one rack's line, or watts, under another name.
    placeholderData: (prev, prevQuery) => prevQuery?.queryKey[1] === where ? keepPreviousData(prev) : undefined
  })
  const buckets = q.data?.buckets ?? []
  const most = Math.max(0, ...buckets.map(b => b.count))
  const partial = buckets.some(b => b.count < most)
  // Every bucket counts once: the number of servers is no weight for time.
  const sum = summarize(buckets.map(b => ({ ...b, count: 1 })))
  const top = sum && buckets.find(b => b.max === sum.max)
  const name = load === 'current' ? 'Current' : 'Power'
  const zone = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find(p => p.type === 'timeZoneName')?.value ?? tz
  return <Section className="load-history" title={`${name} history`} detail={`${scope} · Last ${ranges.find(r => r.value === range)?.label ?? ''} · ${zone}`}
    aside={<Segmented bare label="Chart shows" value={load} options={loads} onChange={onLoad} />}>
    <QueryState query={q} what="load history" isEmpty={buckets.length === 0} emptyText={`No ${name.toLowerCase()} readings in this range.`}>
      {q.data && <div className={`load-body${q.isPlaceholderData ? ' metric-stale' : ''}`} aria-busy={q.isPlaceholderData}>
        <div className="load-plot">
          <MetricChart data={q.data} label={name} unit={load === 'current' ? 'A' : 'W'} timeZone={tz} height={200} axisUnit partial={b => b.count < most}
            facts={b => [[name, text(b.avg)], ['Servers reporting', String(b.count)]]}
            describe={b => `${text(b.avg)} (${b.count} ${b.count === 1 ? 'server' : 'servers'} reporting)`} />
          <p className="field-hint">A gap means no readings at that time.{partial && ` Dashed line: fewer servers reported than at the busiest point (${most} ${most === 1 ? 'server' : 'servers'}), so the total is lower.`}</p>
        </div>
        <div className="load-aside">
          <dl><div><dt>Average</dt><dd>{text(sum?.avg)}</dd></div>
            <div><dt>Highest</dt><dd>{text(sum?.max)}</dd>{top && <dd className="load-when">{formatTime(top.start, tz)}</dd>}</div></dl>
          {buckets.length === 1 && <p className="load-note"><strong>Limited history: 1 sample</strong>A trend needs more readings.</p>}
        </div>
      </div>}
    </QueryState>
  </Section>
}
