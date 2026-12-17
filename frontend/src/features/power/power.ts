import type { MetricSeries, PowerGroup, PowerSummary, SeriesInfo } from '@/api/client'
import { NONE, readingLabel, roleLabel } from '@/features/monitoring/monitoring'

export type Bucket = MetricSeries['buckets'][number]
export type MetricRange = MetricSeries['range']

export const ranges: { value: MetricRange; short: string; label: string }[] = [
  { value: '1h', short: '1j', label: '1 jam' }, { value: '6h', short: '6j', label: '6 jam' }, { value: '24h', short: '24j', label: '24 jam' },
  { value: '7d', short: '7h', label: '7 hari' }, { value: '30d', short: '30h', label: '30 hari' }
]

// Raw polls jitter, so they use the same 2.5 intervals as the server's
// energy estimate. Aggregated buckets are exact: one missing is a gap.
export function gapMs(bucketSeconds: number, resolution: MetricSeries['resolution']): number {
  return bucketSeconds * 1000 * (resolution === 'raw' ? 2.5 : 1.5)
}

/** Groups buckets into drawable runs. Missing time always starts a new run. */
export function splitSegments(buckets: Bucket[], bucketSeconds: number, resolution: MetricSeries['resolution']): Bucket[][] {
  const limit = gapMs(bucketSeconds, resolution)
  const out: Bucket[][] = []
  let prev = -Infinity
  for (const b of buckets) {
    if (b.avg === null) continue
    const t = Date.parse(b.start)
    const run = out.at(-1)
    if (run && t - prev <= limit) run.push(b)
    else out.push([b])
    prev = t
  }
  return out
}

/** Splits one run into solid and dashed lines that share their end points. */
export function lineRuns(run: Bucket[], partial?: (b: Bucket) => boolean): { dashed: boolean; buckets: Bucket[] }[] {
  const out: { dashed: boolean; buckets: Bucket[] }[] = []
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1]!
    const b = run[i]!
    const dashed = partial ? partial(a) || partial(b) : false
    const last = out.at(-1)
    if (last?.dashed === dashed) last.buckets.push(b)
    else out.push({ dashed, buckets: [a, b] })
  }
  return out
}

export interface Summary { last: number; min: number; max: number; avg: number }

export function summarize(buckets: Bucket[]): Summary | null {
  const out = { last: 0, min: Infinity, max: -Infinity, avg: 0 }
  let sum = 0
  let count = 0
  for (const b of buckets) {
    if (b.avg === null || b.min === null || b.max === null) continue
    sum += b.avg * b.count
    count += b.count
    out.last = b.avg
    out.min = Math.min(out.min, b.min)
    out.max = Math.max(out.max, b.max)
  }
  return count === 0 ? null : { ...out, avg: sum / count }
}

const num = (digits: number) => new Intl.NumberFormat('id-ID', { maximumFractionDigits: digits })

export function energyText(e: NonNullable<MetricSeries['energy']>): string {
  if (e.kwh === null) return 'Energi belum dapat diperkirakan'
  const kwh = e.kwh > 0 && e.kwh < 0.01 ? 'kurang dari 0,01' : num(2).format(e.kwh)
  const share = e.coverage < 0.01 ? 'kurang dari 1' : String(Math.floor(e.coverage * 100))
  return `Perkiraan energi ${kwh} kWh dari ${share}% waktu`
}

/** Watts below 10 kW, then kilowatts. No reading is "—", never 0. */
export function wattsText(w: number | null | undefined): string {
  if (w === null || w === undefined) return NONE
  return w < 10_000 ? num(0).format(w) + ' W' : num(2).format(w / 1000) + ' kW'
}

/** Measured input current. Never derived from watts (ADR-0011). */
export function ampsText(a: number | null | undefined): string {
  return a === null || a === undefined ? NONE : num(2).format(a) + ' A'
}

/** Share of a rack's hand-entered ampere limit that is drawn (ADR-0014 amendment). */
export function limitText(amps: number | null | undefined, limit: number | null | undefined): string {
  if (limit === null || limit === undefined) return 'Batas belum diisi'
  if (amps === null || amps === undefined) return `Batas ${ampsText(limit)}`
  return `${Math.round(amps / limit * 100)}% dari ${ampsText(limit)}`
}

/** Warning from 80% of the limit, critical from 100%; nothing when either number is missing. */
export function limitTone(amps: number | null | undefined, limit: number | null | undefined): 'warning' | 'critical' | undefined {
  if (limit === null || limit === undefined || amps === null || amps === undefined) return undefined
  const share = amps / limit
  return share >= 1 ? 'critical' : share >= 0.8 ? 'warning' : undefined
}

export function ampsCoverage(g: Pick<PowerGroup, 'amps_fresh' | 'total'>): string {
  return g.amps_fresh === 0 ? 'Arus tidak dilaporkan server' : `Arus terbaca di ${g.amps_fresh} dari ${g.total} server`
}

/** How many servers the measured current covers. */
export function readText(g: Pick<PowerGroup, 'amps_fresh' | 'total'>): string {
  return `${g.amps_fresh} dari ${g.total} server terbaca`
}

/** Highest measured current first; racks without a reading go last, by name. */
export function sortRacksByAmps(racks: PowerSummary['racks']): PowerSummary['racks'] {
  return racks.toSorted((a, b) => {
    if (a.amps === null || b.amps === null) return a.amps === b.amps ? a.name.localeCompare(b.name) : a.amps === null ? 1 : -1
    return b.amps - a.amps || a.name.localeCompare(b.name)
  })
}

export function coverageText(g: Pick<PowerGroup, 'fresh' | 'monitored' | 'total'>): string {
  if (g.total === 0) return 'Belum ada server'
  const rest = g.total - g.monitored
  return `${g.fresh} dari ${g.total} server terbaca` + (rest > 0 ? ` · ${rest} tidak dipantau` : '')
}

export function niceTicks(min: number, max: number, target = 4): number[] {
  // A span that is only float rounding (1.82 vs 1.8200000000000003) is flat:
  // its ticks would round to one value and give the axis no height.
  if (max - min <= Math.max(Math.abs(min), Math.abs(max)) * 1e-9) {
    const pad = Math.max(Math.abs(max) * 0.05, 0.5)
    return niceTicks(min - pad, max + pad, target)
  }
  const span = max - min
  const rough = span / target
  const mag = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 5, 10].find(m => m * mag >= rough) ?? 10) * mag
  const first = Math.floor(min / step)
  const last = Math.max(Math.ceil(max / step), first + 1)
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
}

/** Axis labels with as many decimals as the step needs, so no two read the same. */
export function tickText(ticks: number[]): string[] {
  const step = Math.abs((ticks[1] ?? 1) - (ticks[0] ?? 0)) || 1
  return ticks.map(t => num(Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)))).format(t))
}

export const seriesId = (s: Pick<SeriesInfo, 'key' | 'scope'>) => `${s.key}/${s.scope}`
export function seriesLabel(s: SeriesInfo): string {
  const role = s.role ? roleLabel[s.role] ?? s.role : ''
  return [readingLabel[s.key] ?? s.key, s.scope && (role && role !== s.scope ? `${s.scope} (${role})` : s.scope)].filter(Boolean).join(' · ')
}
