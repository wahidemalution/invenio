import type { EnergyReport, EnergyRow } from '@/api/client'

export type EnergyPeriod = EnergyReport['period']
export type EnergyGroup = EnergyReport['group']

export const periods: { value: EnergyPeriod; label: string; noun: string; plural: string }[] = [
  { value: 'day', label: 'Daily', noun: 'day', plural: 'days' }, { value: 'week', label: 'Weekly', noun: 'week', plural: 'weeks' },
  { value: 'month', label: 'Monthly', noun: 'month', plural: 'months' }, { value: 'year', label: 'Yearly', noun: 'year', plural: 'years' }
]
export const groups: { value: EnergyGroup; label: string; head: string }[] = [
  { value: 'rack', label: 'By rack', head: 'Rack' }, { value: 'site', label: 'By site', head: 'Site' }, { value: 'device', label: 'By server', head: 'Server' }
]

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' })
const dayFmt = fmt({ day: 'numeric', month: 'short', year: 'numeric' })
const shortDay = fmt({ day: 'numeric', month: 'short' })
const monthFmt = fmt({ month: 'long', year: 'numeric' })
const shortMonth = fmt({ month: 'short', year: '2-digit' })
const date = (iso: string) => new Date(iso + 'T00:00:00Z')

/** Calendar dates from the server are local days of the site already; never shift them. */
export const dayText = (iso: string) => dayFmt.format(date(iso))

export function periodText(period: EnergyPeriod, r: Pick<EnergyRow, 'period_start' | 'period_end'>): string {
  switch (period) {
    case 'day': return dayText(r.period_start)
    case 'week': return `${shortDay.format(date(r.period_start))} to ${dayText(r.period_end)}`
    case 'month': return monthFmt.format(date(r.period_start))
    case 'year': return r.period_start.slice(0, 4)
  }
}

export function periodTick(period: EnergyPeriod, start: string): string {
  return period === 'year' ? start.slice(0, 4) : period === 'month' ? shortMonth.format(date(start)) : shortDay.format(date(start))
}

const kwhFmt = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })
/** No reading is "—", never 0. */
export function kwhText(v: number | null): string {
  if (v === null) return '—'
  return (v > 0 && v < 0.01 ? 'less than 0.01' : kwhFmt.format(v)) + ' kWh'
}

/** Rounded down, so incomplete data never reads as 100%. */
export function percentText(v: number): string {
  return v > 0 && v < 0.01 ? 'less than 1%' : `${Math.floor(v * 100 + 1e-9)}%`
}

export const groupName = (r: Pick<EnergyRow, 'id' | 'name'>) => r.id === null ? 'Outside rack' : r.name
/** Rack codes are unique per room only, so the room belongs to the label. */
export const placeText = (r: Pick<EnergyRow, 'site_code' | 'room_code'>) => [r.site_code, r.room_code].filter(Boolean).join(' · ')

export interface Total { kwh: number | null; covered: number; expected: number; coverage: number }

function add(t: Total, r: EnergyRow) {
  if (r.kwh !== null) t.kwh = (t.kwh ?? 0) + r.kwh
  t.covered += r.covered_seconds
  t.expected += r.expected_seconds
  t.coverage = t.expected > 0 ? Math.min(t.covered / t.expected, 1) : 0
}
const empty = (): Total => ({ kwh: null, covered: 0, expected: 0, coverage: 0 })

export function total(rows: EnergyRow[]): Total {
  const t = empty()
  rows.forEach(r => add(t, r))
  return t
}

/** Average of the finished periods that were read; the running one would pull it down. */
export function finishedAverage(periods: PeriodTotal[]): number | null {
  const done = periods.filter(p => !p.in_progress && p.kwh !== null)
  return done.length === 0 ? null : done.reduce((n, p) => n + (p.kwh ?? 0), 0) / done.length
}

export type PeriodTotal = Total & Pick<EnergyRow, 'period_start' | 'period_end' | 'in_progress'>
export function totalsByPeriod(rows: EnergyRow[]): PeriodTotal[] {
  const out = new Map<string, PeriodTotal>()
  for (const r of rows) {
    const t = out.get(r.period_start) ?? { ...empty(), period_start: r.period_start, period_end: r.period_end, in_progress: r.in_progress }
    add(t, r)
    out.set(r.period_start, t)
  }
  return [...out.values()].sort((a, b) => a.period_start.localeCompare(b.period_start))
}

/** Every period of the range, so the axis shows the time without records too. Those periods stay unknown, never 0. */
export function fillPeriods(period: EnergyPeriod, from: string, to: string, read: PeriodTotal[]): PeriodTotal[] {
  const known = new Map(read.map(p => [p.period_start, p]))
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  const out: PeriodTotal[] = []
  for (let d = date(from); iso(d) <= to;) {
    const next = new Date(d)
    if (period === 'year') next.setUTCFullYear(d.getUTCFullYear() + 1)
    else if (period === 'month') next.setUTCMonth(d.getUTCMonth() + 1)
    else next.setUTCDate(d.getUTCDate() + (period === 'week' ? 7 : 1))
    out.push(known.get(iso(d)) ?? { ...empty(), period_start: iso(d), period_end: iso(new Date(next.getTime() - 86_400_000)), in_progress: false })
    d = next
  }
  return out
}

export type GroupTotal = Total & Pick<EnergyRow, 'id' | 'name' | 'site_id' | 'site_code' | 'room_code' | 'peak_w' | 'peak_at'>
/** Highest use first. Servers outside any rack stay apart per site. */
export function totalsByGroup(rows: EnergyRow[]): GroupTotal[] {
  const out = new Map<string, GroupTotal>()
  for (const r of rows) {
    const key = r.id ?? `none/${r.site_id}`
    const t = out.get(key) ?? { ...empty(), id: r.id, name: r.name, site_id: r.site_id, site_code: r.site_code, room_code: r.room_code, peak_w: null, peak_at: null }
    add(t, r)
    if (r.peak_w !== null && (t.peak_w === null || r.peak_w > t.peak_w)) { t.peak_w = r.peak_w; t.peak_at = r.peak_at }
    out.set(key, t)
  }
  return [...out.values()].sort((a, b) => (b.kwh ?? -1) - (a.kwh ?? -1) || a.name.localeCompare(b.name))
}
