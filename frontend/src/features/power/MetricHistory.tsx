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

const step: Record<string, string> = { '5m': 'per 5 menit', '1h': 'per jam' }

/** Power, current, temperature and fan history of one device. `prefer` is the reading shown first when the device reports it. */
export function MetricHistory({ deviceId, title = 'Riwayat daya dan suhu', prefer = 'power_consumed_w' }: { deviceId: string; title?: string; prefer?: SeriesInfo['key'] }) {
  const tz = useDisplayTimezone()
  const [range, setRange] = useState<MetricRange>('24h')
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
  return <Section title={title} detail="Celah pada garis berarti tidak ada data pada waktu itu.">
    <div className="section-body">
      <QueryState query={list} what="daftar pembacaan" isEmpty={options.length === 0} emptyText="Belum ada riwayat pembacaan untuk perangkat ini.">
        <div className="metric-controls">
          <Tabs value={range} onValueChange={v => setRange(v as MetricRange)}>
            <TabsList aria-label="Rentang grafik">{ranges.map(r => <TabsTrigger key={r.value} value={r.value} aria-label={r.label} title={r.label}>{r.short}</TabsTrigger>)}</TabsList>
          </Tabs>
          <SelectField label="Pembacaan" value={sel ? seriesId(sel) : ''} onChange={e => setChosen(e.target.value)}
            options={options.map(s => ({ value: seriesId(s), label: seriesLabel(s) }))} />
        </div>
        <QueryState query={q} what="riwayat" isEmpty={!sum} emptyText="Tidak ada pembacaan pada rentang ini.">
          {data && sum && sel && <div className={q.isPlaceholderData ? 'metric-stale' : undefined}>
            <dl className="metric-summary">
              <div><dt>Terakhir</dt><dd>{formatReading(sum.last, unit)}</dd></div>
              <div><dt>Minimum</dt><dd>{formatReading(sum.min, unit)}</dd></div>
              <div><dt>Rata-rata</dt><dd>{formatReading(sum.avg, unit)}</dd></div>
              <div><dt>Maksimum</dt><dd>{formatReading(sum.max, unit)}</dd></div>
            </dl>
            <MetricChart data={data} unit={unit} label={seriesLabel(sel)} timeZone={tz} />
            <p className="field-hint">{data.resolution === 'raw' ? 'Setiap titik adalah satu pembacaan.' : `Garis: rata-rata ${step[data.resolution]}. Pita: minimum sampai maksimum.`}</p>
            {data.energy && <p className="metric-energy">{energyText(data.energy)}</p>}
            <details className="metric-table">
              <summary>Tampilkan sebagai tabel</summary>
              <div className="table-scroll"><Table aria-label={`Data ${seriesLabel(sel)}`}>
                <TableHeader><TableRow><TableHead>Waktu</TableHead><TableHead>Minimum</TableHead><TableHead>Rata-rata</TableHead><TableHead>Maksimum</TableHead></TableRow></TableHeader>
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
