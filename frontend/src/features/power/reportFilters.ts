import type { CurrentRow } from '@/api/client'
import { useListParams } from '@/lib/listParams'
import { fillPeriods, groups, periods, type EnergyPeriod } from './energy'
import { loadStatus } from './power'

export type Value = 'highest' | 'average'
export type View = 'matrix' | 'rows'
export const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/** Everything that decides what the report shows, kept in the address. */
export function useReportFilters() {
  const { get, set } = useListParams()
  const day = (key: string) => /^\d{4}-\d\d-\d\d$/.test(get(key)) ? get(key) : ''
  const report = get('report') === 'energy' ? 'energy' as const : 'current' as const
  const period = periods.find(p => p.value === get('period'))?.value ?? 'day'
  const value: Value = get('value') === 'average' ? 'average' : 'highest'
  const group = report === 'current' ? 'rack' as const : groups.find(g => g.value === get('group'))?.value ?? 'rack'
  const view: View = get('view') === 'rows' ? 'rows' : 'matrix'
  const site = get('site'), rack = group === 'site' ? '' : get('rack'), from = day('from'), to = day('to')
  return {
    report, period, value, group, view, site, rack, from, to, set,
    badRange: from !== '' && to !== '' && to < from,
    changed: period !== 'day' || value !== 'highest' || group !== 'rack' || !!(site || rack || from || to),
    reset: () => set({ period: '', value: '', group: '', site: '', rack: '', from: '', to: '' })
  }
}
export type ReportFilters = ReturnType<typeof useReportFilters>

/** Periods of the range that have started; later ones cannot have readings yet. */
export const startedPeriods = (period: EnergyPeriod, from: string, to: string, today: string) =>
  fillPeriods(period, from, to, []).filter(p => p.period_start <= today).length

/** Racks with at least one period in the status, by the value the report shows. */
export function racksIn(status: 'over' | 'near', rows: CurrentRow[], value: Value): number {
  return new Set(rows.filter(r => loadStatus(r[value].total, r.limit_a) === status).map(r => r.id)).size
}
