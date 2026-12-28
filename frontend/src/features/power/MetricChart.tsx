import { useState } from 'react'
import type { MetricSeries } from '@/api/client'
import { formatReading } from '@/features/monitoring/monitoring'
import { curve, gapMs, lineRuns, niceTicks, splitSegments, tickText, type Bucket } from './power'
import { useWidth } from '@/lib/useWidth'

const PAD = { top: 12, right: 16, bottom: 26 }

type ChartData = Pick<MetricSeries, 'from' | 'to' | 'resolution' | 'bucket_seconds' | 'buckets'>

/**
 * Line of the average, with a band from minimum to maximum, in the style of the
 * energy report. Missing time stays empty. Steps touching a partial bucket are
 * dashed. Watts and ampere start at 0, so a small change does not look large.
 */
export function MetricChart({ data, unit, label, timeZone, partial, describe, facts, axisUnit, height = 190 }: {
  data: ChartData; unit: string; label: string; timeZone: string; partial?: (b: Bucket) => boolean; describe?: (b: Bucket) => string
  /** Lines of the box at the pointer. */
  facts?: (b: Bucket) => [label: string, value: string][]; height?: number
  /** Writes the unit at the highest mark of the axis. */
  axisUnit?: boolean
}) {
  const { wrap, width } = useWidth()
  // "20,000 W" needs more room than "20,000".
  const left = axisUnit ? 64 : 52
  const [active, setActive] = useState<number | null>(null)

  const points = data.buckets.filter((b): b is Bucket & { avg: number; min: number; max: number } => b.avg !== null && b.min !== null && b.max !== null)
  const from = Date.parse(data.from)
  const to = Date.parse(data.to)
  const ticks = niceTicks(unit === 'W' || unit === 'A' ? 0 : Math.min(...points.map(p => p.min)), Math.max(...points.map(p => p.max)))
  const lo = ticks[0] as number
  const hi = ticks.at(-1) as number
  const half = data.resolution === 'raw' ? 0 : data.bucket_seconds * 500
  const time = (b: Bucket) => Math.min(Math.max(Date.parse(b.start) + half, from), to)
  const x = (t: number) => left + (t - from) / (to - from) * (width - left - PAD.right)
  const y = (v: number) => height - PAD.bottom - (v - lo) / (hi - lo) * (height - PAD.top - PAD.bottom)
  const at = (b: Bucket, v: number | null) => ({ x: x(time(b)), y: y(v ?? 0) })
  const segments = splitSegments(points, data.bucket_seconds, data.resolution)

  const days = to - from > 24 * 3600_000
  const axis = new Intl.DateTimeFormat('en-GB', days ? { day: 'numeric', month: 'short', timeZone } : { hour: '2-digit', minute: '2-digit', timeZone })
  const full = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone })
  const marks = width < 420 ? 3 : 5
  const tickLabels = tickText(ticks)

  // A refetch can return fewer points than the one the pointer was on.
  const current = active === null ? undefined : points[Math.min(active, points.length - 1)]
  const reading = current && (describe ? describe(current) : `${formatReading(current.avg, unit)}` + (data.resolution === 'raw' ? '' : ` (min ${formatReading(current.min, unit)}, max ${formatReading(current.max, unit)})`))
  const when = current && full.format(new Date(current.start))
  const lines = current && (facts?.(current) ?? [['Average', formatReading(current.avg, unit)],
    ...(data.resolution === 'raw' ? [] : [['Minimum', formatReading(current.min, unit)], ['Maximum', formatReading(current.max, unit)]])] as [string, string][])

  function move(e: React.PointerEvent<SVGSVGElement>) {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    const t = from + (px - left) / (width - left - PAD.right) * (to - from)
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

  return <div className="metric-chart energy-chart" ref={wrap}>
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" tabIndex={0}
      aria-label={`${label} chart. Use the left and right arrow keys to read values.`}
      onPointerMove={move} onPointerDown={move} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)} onKeyDown={key}>
      {ticks.map((t, i) => <g key={t}>
        <line className="chart-grid" x1={left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
        <text className="chart-text" x={left - 8} y={y(t)} dy="0.32em" textAnchor="end">{tickLabels[i]}{axisUnit && i === ticks.length - 1 && ` ${unit}`}</text>
      </g>)}
      {Array.from({ length: marks + 1 }, (_, i) => {
        const t = from + (to - from) * i / marks
        return <text key={i} className="chart-text" x={x(t)} y={height - 6} textAnchor={i === 0 ? 'start' : i === marks ? 'end' : 'middle'}>{axis.format(new Date(t))}</text>
      })}
      {segments.map(s => <g key={s[0]!.start} data-segment>
        {data.resolution !== 'raw' && s.length > 1 && <path className="chart-band" d={`${curve(s.map(b => at(b, b.max)))}${curve(s.toReversed().map(b => at(b, b.min)), 'L')}Z`} />}
        {s.length > 1 ? lineRuns(s, partial).map(r => <path key={r.buckets[0]!.start} className={r.dashed ? 'chart-line chart-line-partial' : 'chart-line'} d={curve(r.buckets.map(b => at(b, b.avg)))} />)
          : <circle className="chart-dot" cx={x(time(s[0]!))} cy={y(s[0]!.avg ?? 0)} r={4} />}
      </g>)}
      {current && <>
        <line className="chart-cross" x1={x(time(current))} x2={x(time(current))} y1={PAD.top} y2={height - PAD.bottom} />
        <circle className="chart-marker" cx={x(time(current))} cy={y(current.avg)} r={5} />
      </>}
    </svg>
    {current && lines && <div className="energy-tip" aria-hidden="true" style={x(time(current)) > width / 2 ? { right: width - x(time(current)) + 12 } : { left: x(time(current)) + 12 }}>
      <strong>{when}</strong>
      {lines.map(([name, value]) => <span key={name}>{name}<b>{value}</b></span>)}
    </div>}
    <p className="sr-only" role="status">{current && `${when} · ${reading}`}</p>
  </div>
}
