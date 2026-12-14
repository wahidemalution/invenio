import { useState } from 'react'
import { kwhText, percentText, periodText, periodTick, type EnergyPeriod, type PeriodTotal } from './energy'
import { niceTicks } from './power'
import { useChartWidth } from './useChartWidth'

const HEIGHT = 190
const PAD = { top: 10, right: 14, bottom: 24, left: 52 }
/** Below this share of read time a bar is drawn hatched: it shows less than was used. */
export const FULL_COVERAGE = 0.95

/** Energy per period as bars from zero. A period without readings has no bar. */
export function EnergyChart({ data, period }: { data: PeriodTotal[]; period: EnergyPeriod }) {
  const { wrap, width } = useChartWidth()
  const [active, setActive] = useState<number | null>(null)
  const ticks = niceTicks(0, Math.max(...data.map(d => d.kwh ?? 0)) || 1)
  const hi = ticks.at(-1) as number
  const slot = (width - PAD.left - PAD.right) / data.length
  const bar = Math.max(1, Math.min(slot - 2, 44))
  const y = (v: number) => HEIGHT - PAD.bottom - v / hi * (HEIGHT - PAD.top - PAD.bottom)
  const every = Math.ceil(data.length / Math.max(1, Math.floor((width - PAD.left) / 74)))
  const tick = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 })
  const current = active === null ? undefined : data[Math.min(active, data.length - 1)]

  function move(e: React.PointerEvent<SVGSVGElement>) {
    const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left) / slot)
    setActive(i >= 0 && i < data.length ? i : null)
  }
  function key(e: React.KeyboardEvent) {
    const last = data.length - 1
    const i = active ?? last
    const next = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? last : null
    if (next === null) return
    e.preventDefault()
    setActive(Math.max(0, Math.min(last, next)))
  }

  return <div className="metric-chart" ref={wrap}>
    <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" tabIndex={0}
      aria-label="Grafik energi per periode dalam kWh. Gunakan tombol panah kiri dan kanan untuk membaca nilai."
      onPointerMove={move} onPointerDown={move} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)} onKeyDown={key}>
      <defs><pattern id="energy-partial" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect className="energy-hatch" width="6" height="6" /><line className="energy-hatch-line" x1="0" x2="0" y1="0" y2="6" />
      </pattern></defs>
      {ticks.map(t => <g key={t}>
        <line className="chart-grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
        <text className="chart-text" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{tick.format(t)}</text>
      </g>)}
      {data.map((d, i) => {
        const x = PAD.left + slot * i + (slot - bar) / 2
        const h = y(0) - y(d.kwh ?? 0)
        const r = Math.min(4, bar / 2, h)
        return <g key={d.period_start}>
          {d.kwh !== null && <path className={`chart-bar${d.coverage < FULL_COVERAGE ? ' chart-bar-partial' : ''}${current === d ? ' chart-bar-active' : ''}`}
            d={`M${x},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}v${h - r}z`} />}
          {i % every === 0 && <text className="chart-text" x={x + bar / 2} y={HEIGHT - 6} textAnchor="middle">{periodTick(period, d.period_start)}</text>}
        </g>
      })}
    </svg>
    <p className="chart-readout" role="status">{current
      ? `${periodText(period, current)} · ${current.kwh === null ? 'tidak ada pembacaan' : kwhText(current.kwh)} · cakupan ${percentText(current.coverage)}${current.in_progress ? ' · masih berjalan' : ''}`
      : 'Arahkan kursor atau pakai tombol panah untuk membaca nilai.'}</p>
  </div>
}
