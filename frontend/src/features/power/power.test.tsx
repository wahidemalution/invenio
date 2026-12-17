import { describe, expect, it } from 'vitest'
import type { MetricSeries } from '@/api/client'
import { coverageText, energyText, niceTicks, tickText, splitSegments, summarize, wattsText, ampsText, ampsCoverage, limitText, limitTone } from './power'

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
    expect(energyText(e({}))).toBe('Perkiraan energi 9,6 kWh dari 87% waktu')
  })
  it('does not round partial coverage up to 100%', () => {
    expect(energyText(e({ coverage: 0.998 }))).toContain('99%')
  })
  it('never shows a small estimate or coverage as zero', () => {
    expect(energyText(e({ kwh: 0.0035, coverage: 0.004 }))).toBe('Perkiraan energi kurang dari 0,01 kWh dari kurang dari 1% waktu')
  })
  it('says so when nothing was covered', () => {
    expect(energyText(e({ kwh: null, coverage: 0 }))).toBe('Energi belum dapat diperkirakan')
  })
})

describe('power totals', () => {
  it('shows missing watts as a dash and large totals in kW', () => {
    expect(wattsText(null)).toBe('—')
    expect(wattsText(812)).toBe('812 W')
    expect(wattsText(12_340)).toBe('12,34 kW')
  })
  it('names fresh, monitored and total devices', () => {
    expect(coverageText({ fresh: 2, monitored: 3, total: 4 })).toBe('2 dari 4 server terbaca · 1 tidak dipantau')
    expect(coverageText({ fresh: 4, monitored: 4, total: 4 })).toBe('4 dari 4 server terbaca')
    expect(coverageText({ fresh: 0, monitored: 0, total: 0 })).toBe('Belum ada server')
    expect(ampsText(null)).toBe('—')
    expect(ampsText(0.9)).toBe('0,9 A')
    expect(ampsText(0)).toBe('0 A')
    expect(ampsCoverage({ amps_fresh: 2, total: 5 })).toBe('Arus terbaca di 2 dari 5 server')
    expect(ampsCoverage({ amps_fresh: 0, total: 5 })).toBe('Arus tidak dilaporkan server')
  })
})

describe('niceTicks', () => {
  it('prints enough decimals to tell neighbouring ticks apart', () => {
    expect(tickText([0, 0.005, 0.01, 0.015, 0.02])).toEqual(['0', '0,005', '0,01', '0,015', '0,02'])
    expect(tickText([0, 500, 1000])).toEqual(['0', '500', '1.000'])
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
    expect(limitText(7.5, 16)).toBe('47% dari 16 A')
    expect(limitText(null, 16)).toBe('Batas 16 A')
    expect(limitText(7.5, null)).toBe('Batas belum diisi')
    expect(limitText(null, null)).toBe('Batas belum diisi')
    expect(limitText(16.5, 16)).toBe('103% dari 16 A')
  })
  it('warns from 80% and is critical from 100%, and says nothing without both numbers', () => {
    expect(limitTone(12, 16)).toBeUndefined()
    expect(limitTone(12.8, 16)).toBe('warning')
    expect(limitTone(16, 16)).toBe('critical')
    expect(limitTone(null, 16)).toBeUndefined()
    expect(limitTone(20, null)).toBeUndefined()
  })
})
