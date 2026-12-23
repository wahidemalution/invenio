import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type PowerGroup } from '@/api/client'
import { Section } from '@/components/layout/Section'
import { QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { LimitNote } from './LimitNote'
import { MetricChart } from './MetricChart'
import { ampsCoverage, ampsText, coverageText, ranges, summarize, wattsText, type MetricRange } from './power'

type Load = 'current' | 'power'

/** Ampere or watts of the chosen racks over time, in the style of the energy report (ADR-0021). */
export function LoadChart({ siteId, rackId, range, group, limit, scope }: {
  siteId?: string; rackId?: string; range: MetricRange; group: PowerGroup; limit?: number | null; scope: string
}) {
  const tz = useDisplayTimezone()
  const [load, setLoad] = useState<Load>('current')
  const text = load === 'current' ? ampsText : wattsText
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
  return <Section className="energy-usage" title={`Load of ${scope}`} detail={`Last ${ranges.find(r => r.value === range)?.label ?? ''}`} aside={<div className="energy-metrics" role="group" aria-label="Chart shows">
    {([['current', 'Current (A+B)', ampsText(group.amps)], ['power', 'Power', wattsText(group.watts)]] as const).map(([key, label, value]) =>
      <button key={key} type="button" className="energy-metric" aria-pressed={load === key} onClick={() => setLoad(key)}><span>{label}</span>{' '}<strong>{value}</strong></button>)}
  </div>}>
    <div className="section-body">
      <dl className="metric-summary energy-summary load-summary">
        {load === 'current' && <>
          <div><dt>PSU A</dt><dd>{ampsText(group.amps_a)}</dd></div>
          <div><dt>PSU B</dt><dd>{ampsText(group.amps_b)}</dd></div>
          {limit !== undefined && <div><dt>Limit</dt><dd><LimitNote amps={group.amps} limit={limit} /></dd></div>}
        </>}
        <div><dt>Average</dt><dd>{text(sum?.avg)}</dd></div>
        <div><dt>Highest</dt><dd>{text(sum?.max)}{top && <small className="block muted">{formatTime(top.start, tz)}</small>}</dd></div>
      </dl>
      <QueryState query={q} what="load history" isEmpty={buckets.length === 0} emptyText={`No ${name.toLowerCase()} readings in this range.`}>
        {q.data && <div className={q.isPlaceholderData ? 'metric-stale' : undefined}>
          <MetricChart data={q.data} label={name} unit={load === 'current' ? 'A' : 'W'} timeZone={tz} height={260} partial={b => b.count < most}
            facts={b => [[name, text(b.avg)], ['Servers reporting', String(b.count)]]}
            describe={b => `${text(b.avg)} (${b.count} ${b.count === 1 ? 'server' : 'servers'} reporting)`} />
          {partial && <p className="field-hint">Dashed line: fewer servers reported than at the busiest point ({most} {most === 1 ? 'server' : 'servers'}), so the total is lower.</p>}
        </div>}
      </QueryState>
      <p className="field-hint">{load === 'current' ? ampsCoverage(group) : coverageText(group)}</p>
    </div>
  </Section>
}
