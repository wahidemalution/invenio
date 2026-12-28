import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type SeriesInfo } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { QueryState } from '@/features/inventory/shared'
import { formatReading } from '@/features/monitoring/monitoring'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { MetricChart } from './MetricChart'
import { energyText, ranges, seriesId, seriesLabel, summarize, type MetricRange } from './power'

const step: Record<string, string> = { '5m': 'per 5 minutes', '1h': 'per hour' }

/** Power, current, temperature and fan history of one device. `prefer` is the reading shown first when the device reports it; with `range` the page chooses the time. */
export function MetricHistory({ deviceId, title = 'Power and temperature history', prefer = 'power_consumed_w', range: given }: { deviceId: string; title?: string; prefer?: SeriesInfo['key']; range?: MetricRange }) {
  const tz = useDisplayTimezone()
  const [own, setRange] = useState<MetricRange>('24h')
  const range = given ?? own
  const [chosen, setChosen] = useState('')
  const list = useQuery({ queryKey: ['metrics', deviceId, 'series'], queryFn: () => api.deviceMetrics(deviceId, {}), refetchInterval: 60_000 })
  const options = list.data?.series ?? []
  const sel = options.find(s => seriesId(s) === chosen) ?? options.find(s => s.key === prefer && s.scope === '') ?? options.find(s => s.key === 'power_consumed_w' && s.scope === '') ?? options[0]
  const q = useQuery({
    queryKey: ['metrics', deviceId, sel ? seriesId(sel) : '', range],
    queryFn: () => api.deviceMetrics(deviceId, { key: sel!.key, scope: sel!.scope, range }),
    enabled: !!sel, refetchInterval: 60_000,
    // Keep the frame while the range changes, but never show one sensor's line under another's name.
    placeholderData: (prev, prevQuery) => prevQuery?.queryKey[2] === (sel ? seriesId(sel) : '') ? keepPreviousData(prev) : undefined
  })
  const data = q.data
  const sum = data ? summarize(data.buckets) : null
  const unit = sel?.unit ?? ''
  return <Section title={title} detail="Gaps indicate no data at that time.">
    <div className="section-body">
      <QueryState query={list} what="reading list" isEmpty={options.length === 0} emptyText="No reading history for this device yet.">
        <div className="metric-controls">
          {!given && <Tabs value={range} onValueChange={v => setRange(v as MetricRange)}>
            <TabsList aria-label="Chart range">{ranges.map(r => <TabsTrigger key={r.value} value={r.value} aria-label={r.label} title={r.label}>{r.short}</TabsTrigger>)}</TabsList>
          </Tabs>}
          <SelectField label="Reading" value={sel ? seriesId(sel) : ''} onChange={e => setChosen(e.target.value)}
            options={options.map(s => ({ value: seriesId(s), label: seriesLabel(s) }))} />
        </div>
        <QueryState query={q} what="history" isEmpty={!sum} emptyText="No readings in this range.">
          {data && sum && sel && <div className={q.isPlaceholderData ? 'metric-stale' : undefined}>
            <dl className="metric-summary">
              <div><dt>Latest</dt><dd>{formatReading(sum.last, unit)}</dd></div>
              <div><dt>Minimum</dt><dd>{formatReading(sum.min, unit)}</dd></div>
              <div><dt>Average</dt><dd>{formatReading(sum.avg, unit)}</dd></div>
              <div><dt>Maximum</dt><dd>{formatReading(sum.max, unit)}</dd></div>
            </dl>
            <MetricChart data={data} unit={unit} label={seriesLabel(sel)} timeZone={tz} />
            <p className="field-hint">{data.resolution === 'raw' ? 'Each point is one reading.' : `Line: average ${step[data.resolution]}. Band: minimum to maximum.`}</p>
            {data.energy && <p className="metric-energy">{energyText(data.energy)}</p>}
            <details className="metric-table">
              <summary>Show as table</summary>
              <div className="table-scroll"><Table aria-label={`${seriesLabel(sel)} data`}>
                <TableHeader><TableRow><TableHead>Time</TableHead><TableHead>Minimum</TableHead><TableHead>Average</TableHead><TableHead>Maximum</TableHead></TableRow></TableHeader>
                <TableBody>{data.buckets.toReversed().map(b => <TableRow key={b.start}>
                  <TableCell>{formatTime(b.start, tz)}</TableCell><TableCell className="mono">{formatReading(b.min, unit)}</TableCell>
                  <TableCell className="mono">{formatReading(b.avg, unit)}</TableCell><TableCell className="mono">{formatReading(b.max, unit)}</TableCell>
                </TableRow>)}</TableBody>
              </Table></div>
            </details>
          </div>}
        </QueryState>
      </QueryState>
    </div>
  </Section>
}
