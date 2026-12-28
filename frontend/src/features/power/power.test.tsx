import { describe, expect, it } from 'vitest'
import type { MetricSeries } from '@/api/client'
import { coverageText, energyText, niceTicks, tickText, splitSegments, summarize, wattsText, ampsText, ampsCoverage, limitText, limitTone, limitPercent, loadStatus, ampsFixed } from './power'

const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 3, min)).toISOString()
const b = (min: number, v: number, count = 1) => ({ start: at(min), count, min: v - 1, max: v + 1, avg: v, covered_seconds: 60 })

describe('splitSegments', () => {
  it('breaks the line where samples are missing and never bridges it', () => {
    const segments = splitSegments([b(0, 400), b(1, 410), b(10, 420), b(11, 430)], 60, 'raw')
    expect(segments.map(s => s.map(x => x.avg))).toEqual([[400, 410], [420, 430]])
  })
  it('tolerates sampling jitter in raw data but not a missing aggregated bucket', () => {
    expect(splitSegments([b(0, 1), b(2, 2)], 60, 'raw')).toHaveLength(1)
    expect(splitSegments([b(0, 1), b(5, 2), b(15, 3)], 300, '5m')).toHaveLength(2)
  })
  it('returns nothing for no data', () => expect(splitSegments([], 60, 'raw')).toEqual([]))
})

describe('summarize', () => {
  it('weights the average by sample count', () => {
    expect(summarize([b(0, 100, 1), b(5, 200, 3)])).toEqual({ last: 200, min: 99, max: 201, avg: 175 })
  })
  it('is null without data, never zero', () => expect(summarize([])).toBeNull())
})

describe('energyText', () => {
  const e = (over: Partial<NonNullable<MetricSeries['energy']>>) => ({ kwh: 9.6, covered_seconds: 75_168, expected_seconds: 86_400, coverage: 0.87, ...over })
  it('always says it is an estimate and how much of the time it covers', () => {
    expect(energyText(e({}))).toBe('Estimated energy: 9.6 kWh over 87% of the time')
  })
  it('does not round partial coverage up to 100%', () => {
    expect(energyText(e({ coverage: 0.998 }))).toContain('99%')
  })
  it('never shows a small estimate or coverage as zero', () => {
    expect(energyText(e({ kwh: 0.0035, coverage: 0.004 }))).toBe('Estimated energy: less than 0.01 kWh over less than 1% of the time')
  })
  it('says so when nothing was covered', () => {
    expect(energyText(e({ kwh: null, coverage: 0 }))).toBe('Energy cannot be estimated yet')
  })
})

describe('power totals', () => {
  it('shows missing watts as a dash and large totals in kW', () => {
    expect(wattsText(null)).toBe('—')
    expect(wattsText(812)).toBe('812 W')
    expect(wattsText(12_340)).toBe('12.34 kW')
  })
  it('names fresh, monitored and total devices', () => {
    expect(coverageText({ fresh: 2, monitored: 3, total: 4 })).toBe('2 of 4 servers reporting · 1 not monitored')
    expect(coverageText({ fresh: 4, monitored: 4, total: 4 })).toBe('4 of 4 servers reporting')
    expect(coverageText({ fresh: 0, monitored: 0, total: 0 })).toBe('No servers yet')
    expect(ampsText(null)).toBe('—')
    expect(ampsText(0.9)).toBe('0.9 A')
    expect(ampsText(0)).toBe('0 A')
    expect(ampsCoverage({ amps_fresh: 2, total: 5 })).toBe('Current reported by 2 of 5 servers')
    expect(ampsCoverage({ amps_fresh: 0, total: 5 })).toBe('No servers report current')
  })
})

describe('niceTicks', () => {
  it('prints enough decimals to tell neighbouring ticks apart', () => {
    expect(tickText([0, 0.005, 0.01, 0.015, 0.02])).toEqual(['0', '0.005', '0.01', '0.015', '0.02'])
    expect(tickText([0, 500, 1000])).toEqual(['0', '500', '1,000'])
  })
  it('surrounds the data with round values', () => {
    const t = niceTicks(412, 468)
    expect(t[0]).toBeLessThanOrEqual(412)
    expect(t.at(-1)).toBeGreaterThanOrEqual(468)
    expect(t.length).toBeLessThanOrEqual(7)
  })
  it('keeps a flat line away from the edges', () => {
    const t = niceTicks(212, 212)
    expect(t[0]).toBeLessThan(207)
    expect(t.at(-1)).toBeGreaterThan(217)
  })
  it('treats a line that differs only by float rounding as flat, so the axis has a height', () => {
    const t = niceTicks(1.82, 1.8200000000000003)
    expect(new Set(t).size).toBe(t.length)
    expect(t[0]).toBeLessThan(1.82)
    expect(t.at(-1)).toBeGreaterThan(1.82)
  })
})

describe('rack ampere limit (ADR-0014 amendment)', () => {
  it('says how much of the limit is drawn, or why it cannot', () => {
    expect(limitText(7.5, 16)).toBe('47% of 16 A')
    expect(limitText(null, 16)).toBe('Limit 16 A')
    expect(limitText(7.5, null)).toBe('No limit set')
    expect(limitText(null, null)).toBe('No limit set')
    expect(limitText(16.5, 16)).toBe('103% of 16 A')
  })
  it('warns from 80% and is critical from 100%, and says nothing without both numbers', () => {
    expect(limitTone(12, 16)).toBeUndefined()
    expect(limitTone(12.8, 16)).toBe('warning')
    expect(limitTone(16, 16)).toBe('critical')
    expect(limitTone(null, 16)).toBeUndefined()
    expect(limitTone(20, null)).toBeUndefined()
  })
  it('never rounds a percentage across a threshold', () => {
    expect(limitPercent(9.96, 10)).toBe('99%')
    expect(limitPercent(7.96, 10)).toBe('79%')
    expect(limitPercent(1.44, 1.2)).toBe('120%')
    expect(limitPercent(10, 10)).toBe('100%')
    expect(limitText(19.96, 20)).toBe('99% of 20 A')
  })
  it('sorts every load into one status, from the unrounded value', () => {
    expect(loadStatus(7.99, 10)).toBe('normal')
    expect(loadStatus(8, 10)).toBe('near')
    expect(loadStatus(9.999, 10)).toBe('near')
    expect(loadStatus(10, 10)).toBe('over')
    expect(loadStatus(5, null)).toBe('no-limit')
    expect(loadStatus(5, 0)).toBe('no-limit')
    expect(loadStatus(null, 10)).toBe('no-reading')
    expect(loadStatus(null, null)).toBe('no-reading')
    expect(loadStatus(Number.NaN, 10)).toBe('no-reading')
  })
  it('writes measured ampere with two decimals and keeps a missing one missing', () => {
    expect(ampsFixed(12.4)).toBe('12.40 A')
    expect(ampsFixed(0)).toBe('0.00 A')
    expect(ampsFixed(null)).toBe('—')
  })
})
