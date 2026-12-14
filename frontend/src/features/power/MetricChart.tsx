import { useState } from 'react'
import type { MetricSeries } from '@/api/client'
import { formatReading } from '@/features/monitoring/monitoring'
import { gapMs, lineRuns, niceTicks, splitSegments, type Bucket } from './power'
import { useChartWidth } from './useChartWidth'

const HEIGHT = 190
const PAD = { top: 10, right: 14, bottom: 24, left: 44 }

type ChartData = Pick<MetricSeries, 'from' | 'to' | 'resolution' | 'bucket_seconds' | 'buckets'>

/**
 * Line of the average, with a band from minimum to maximum. Missing time stays
 * empty. Steps touching a partial bucket are dashed.
 */
export function MetricChart({ data, unit, label, timeZone, partial, describe }: {
  data: ChartData; unit: string; label: string; timeZone: string; partial?: (b: Bucket) => boolean; describe?: (b: Bucket) => string
}) {
  const { wrap, width } = useChartWidth()
  const [active, setActive] = useState<number | null>(null)

  const points = data.buckets.filter((b): b is Bucket & { avg: number; min: number; max: number } => b.avg !== null && b.min !== null && b.max !== null)
  const from = Date.parse(data.from)
  const to = Date.parse(data.to)
  const ticks = niceTicks(Math.min(...points.map(p => p.min)), Math.max(...points.map(p => p.max)))
  const lo = ticks[0] as number
  const hi = ticks.at(-1) as number
  const half = data.resolution === 'raw' ? 0 : data.bucket_seconds * 500
  const time = (b: Bucket) => Math.min(Math.max(Date.parse(b.start) + half, from), to)
  const x = (t: number) => PAD.left + (t - from) / (to - from) * (width - PAD.left - PAD.right)
  const y = (v: number) => HEIGHT - PAD.bottom - (v - lo) / (hi - lo) * (HEIGHT - PAD.top - PAD.bottom)
  const at = (b: Bucket, v: number | null) => `${x(time(b)).toFixed(1)},${y(v ?? 0).toFixed(1)}`
  const segments = splitSegments(points, data.bucket_seconds, data.resolution)

  const days = to - from > 24 * 3600_000
  const axis = new Intl.DateTimeFormat('id-ID', days ? { day: 'numeric', month: 'short', timeZone } : { hour: '2-digit', minute: '2-digit', timeZone })
  const full = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone })
  const marks = width < 420 ? 3 : 5
  const tick = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 })

  // A refetch can return fewer points than the one the pointer was on.
  const current = active === null ? undefined : points[Math.min(active, points.length - 1)]
  const reading = current && (describe ? describe(current) : `${formatReading(current.avg, unit)}` + (data.resolution === 'raw' ? '' : ` (min ${formatReading(current.min, unit)}, maks ${formatReading(current.max, unit)})`))
  const text = current && `${full.format(new Date(current.start))} · ${reading}`

  function move(e: React.PointerEvent<SVGSVGElement>) {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    const t = from + (px - PAD.left) / (width - PAD.left - PAD.right) * (to - from)
    let best = 0
    points.forEach((p, i) => { if (Math.abs(time(p) - t) < Math.abs(time(points[best]!) - t)) best = i })
    // Inside a gap there is nothing to read; do not snap across it.
    setActive(points[best] && Math.abs(time(points[best]!) - t) <= Math.max(gapMs(data.bucket_seconds, data.resolution), (to - from) / 60) ? best : null)
  }
  function key(e: React.KeyboardEvent) {
    const last = points.length - 1
    const i = active ?? last
    const next = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? last : null
    if (next === null) return
    e.preventDefault()
    setActive(Math.max(0, Math.min(last, next)))
  }

  return <div className="metric-chart" ref={wrap}>
    <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" tabIndex={0}
      aria-label={`Grafik ${label}. Gunakan tombol panah kiri dan kanan untuk membaca nilai.`}
      onPointerMove={move} onPointerDown={move} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)} onKeyDown={key}>
      {ticks.map(t => <g key={t}>
        <line className="chart-grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
        <text className="chart-text" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{tick.format(t)}</text>
      </g>)}
      {Array.from({ length: marks + 1 }, (_, i) => {
        const t = from + (to - from) * i / marks
        return <text key={i} className="chart-text" x={x(t)} y={HEIGHT - 6} textAnchor={i === 0 ? 'start' : i === marks ? 'end' : 'middle'}>{axis.format(new Date(t))}</text>
      })}
      {segments.map(s => <g key={s[0]!.start} data-segment>
        {data.resolution !== 'raw' && s.length > 1 && <polygon className="chart-band" points={[...s.map(b => at(b, b.max)), ...s.toReversed().map(b => at(b, b.min))].join(' ')} />}
        {s.length > 1 ? lineRuns(s, partial).map(r => <polyline key={r.buckets[0]!.start} className={r.dashed ? 'chart-line chart-line-partial' : 'chart-line'} points={r.buckets.map(b => at(b, b.avg)).join(' ')} />)
          : <circle className="chart-dot" cx={x(time(s[0]!))} cy={y(s[0]!.avg ?? 0)} r={2.5} />}
      </g>)}
      {current && <>
        <line className="chart-cross" x1={x(time(current))} x2={x(time(current))} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
        <circle className="chart-marker" cx={x(time(current))} cy={y(current.avg)} r={4} />
      </>}
    </svg>
    <p className="chart-readout" role="status">{text ?? 'Arahkan kursor atau pakai tombol panah untuk membaca nilai.'}</p>
  </div>
}
