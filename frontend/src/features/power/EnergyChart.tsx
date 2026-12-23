import { useState } from 'react'
import { useWidth } from '@/lib/useWidth'
import { kwhText, percentText, periodText, periodTick, type EnergyPeriod, type PeriodTotal } from './energy'
import { niceTicks, tickText } from './power'

export type EnergyMetric = 'energy' | 'coverage'
const HEIGHT = 260
const PAD = { top: 12, right: 16, bottom: 26, left: 52 }
/** Below this share of read time a period shows less than was used. */
export const FULL_COVERAGE = 0.95

export const isPartial = (p: PeriodTotal) => p.expected > 0 && p.coverage < FULL_COVERAGE
/** Null when nothing is known: a period without records has no coverage either. */
const valueOf = (p: PeriodTotal, metric: EnergyMetric) => metric === 'energy' ? p.kwh : p.expected > 0 ? p.coverage * 100 : null

function facts(p: PeriodTotal) {
  const status = p.kwh === null ? ['No readings'] : isPartial(p) ? ['Partial coverage'] : []
  if (p.in_progress) status.push('In progress')
  return { energy: kwhText(p.kwh), coverage: p.expected > 0 ? percentText(p.coverage) : '—', status }
}

/** One value per period as a line. It breaks where nothing was read; partial and lone periods get a marker. */
export function EnergyChart({ data, period, metric }: { data: PeriodTotal[]; period: EnergyPeriod; metric: EnergyMetric }) {
  const { wrap, width } = useWidth()
  const [active, setActive] = useState<number | null>(null)
  const plotW = width - PAD.left - PAD.right, last = data.length - 1
  const ticks = metric === 'coverage' ? [0, 25, 50, 75, 100] : niceTicks(0, Math.max(...data.map(d => d.kwh ?? 0)) || 1)
  const labels = metric === 'coverage' ? ticks.map(t => `${t}%`) : tickText(ticks)
  const hi = ticks.at(-1) as number
  const x = (i: number) => last === 0 ? PAD.left + plotW / 2 : PAD.left + i * plotW / last
  const y = (v: number) => HEIGHT - PAD.bottom - v / hi * (HEIGHT - PAD.top - PAD.bottom)
  const every = Math.ceil(data.length / Math.max(1, Math.floor(plotW / 78)))
  const values = data.map(d => valueOf(d, metric))

  const segments: { i: number; v: number }[][] = []
  values.forEach((v, i) => {
    if (v === null) return
    if (i > 0 && values[i - 1] !== null) segments.at(-1)?.push({ i, v }); else segments.push([{ i, v }])
  })
  // Level at every reading, so the curve never passes a value that was not read.
  const path = (s: { i: number; v: number }[]) => s.map((p, n) => {
    const at = `${x(p.i)},${y(p.v)}`, prev = s[n - 1]
    if (!prev) return `M${at}`
    const bend = (x(p.i) - x(prev.i)) * 0.43
    return `C${x(prev.i) + bend},${y(prev.v)} ${x(p.i) - bend},${y(p.v)} ${at}`
  }).join('')
  const lone = new Set(segments.filter(s => s.length === 1).map(s => s[0]?.i))

  const at = active === null ? null : Math.min(active, last)
  const current = at === null ? undefined : data[at]
  const f = current && facts(current)

  function move(e: React.PointerEvent<SVGSVGElement>) {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left
    setActive(Math.max(0, Math.min(last, Math.round(px / plotW * last))))
  }
  function key(e: React.KeyboardEvent) {
    const i = active ?? last
    const next = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? last : null
    if (next === null) return
    e.preventDefault()
    setActive(Math.max(0, Math.min(last, next)))
  }

  return <div className="metric-chart energy-chart" ref={wrap}>
    <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" tabIndex={0}
      aria-label={`${metric === 'energy' ? 'Reported energy per period in kWh' : 'Time coverage per period in %'} chart. Use the left and right arrow keys to read values.`}
      onPointerMove={move} onPointerDown={move} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)} onKeyDown={key}>
      {ticks.map((t, i) => <g key={t}>
        <line className="chart-grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
        <text className="chart-text" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{labels[i]}</text>
      </g>)}
      {data.map((d, i) => (i === last || (i % every === 0 && last - i >= every / 2)) &&
        <text key={d.period_start} className="chart-text" x={x(i)} y={HEIGHT - 6} textAnchor={last === 0 ? 'middle' : i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{periodTick(period, d.period_start)}</text>)}
      {at !== null && <line className="chart-cross" x1={x(at)} x2={x(at)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />}
      {segments.filter(s => s.length > 1).map(s => <path key={s[0]?.i} data-segment className="chart-line" d={path(s)} />)}
      {data.map((d, i) => {
        const v = values[i]
        if (v === null || v === undefined || !(isPartial(d) || lone.has(i))) return null
        return <circle key={d.period_start} className={`energy-dot${isPartial(d) ? ' energy-dot-partial' : ''}`} cx={x(i)} cy={y(v)} r={4} />
      })}
      {at !== null && typeof values[at] === 'number' && <circle className="chart-marker" cx={x(at)} cy={y(values[at])} r={5} />}
    </svg>
    {current && f && at !== null && <div className="energy-tip" aria-hidden="true" style={x(at) > width / 2 ? { right: width - x(at) + 12 } : { left: x(at) + 12 }}>
      <strong>{periodText(period, current)}</strong>
      <span>Reported energy<b>{f.energy}</b></span><span>Time coverage<b>{f.coverage}</b></span>
      {f.status.length > 0 && <span>Status<b>{f.status.join(', ')}</b></span>}
    </div>}
    <p className="sr-only" role="status" aria-label="Chart value">{current && f && [periodText(period, current), `Reported energy ${f.energy}`, `Time coverage ${f.coverage}`, ...f.status].join(' · ')}</p>
  </div>
}
