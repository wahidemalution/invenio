import { describe, expect, it } from 'vitest'
import type { ElevationPlacement, Reservation } from '@/api/client'
import {
  GEOMETRY, drawingHeight, freeOnBothLanes, laneSlots, layoutLane, onLane, placementText, rowY, spanRows, truncate, uLabels, uToRow, unitRange, utilization
} from './elevation'

const placement = (over: Partial<ElevationPlacement>): ElevationPlacement => ({
  placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Contoh', type_model: 'M1',
  category: 'server', start_u: 10, height_u: 2, face: 'full', ...over
})
const reservation = (over: Partial<Reservation>): Reservation => ({
  id: 'r1', rack_id: 'k1', start_u: 20, height_u: 2, face: 'full', reason: 'Pengadaan Q1', expires_at: null, status: 'active', created_at: '2026-12-01T00:00:00Z', ...over
})

describe('U to row mapping', () => {
  it('labels run 42..1 top to bottom for bottom_up and 1..42 for top_down', () => {
    const up = uLabels(42, 'bottom_up')
    expect(up[0]).toBe(42)
    expect(up[41]).toBe(1)
    const down = uLabels(42, 'top_down')
    expect(down[0]).toBe(1)
    expect(down[41]).toBe(42)
    expect(up).toHaveLength(42)
  })
  it('puts the highest U on the top row for bottom_up', () => {
    expect(uToRow(42, 42, 'bottom_up')).toBe(0)
    expect(uToRow(1, 42, 'bottom_up')).toBe(41)
  })
  it('puts U1 on the top row for top_down', () => {
    expect(uToRow(1, 42, 'top_down')).toBe(0)
    expect(uToRow(42, 42, 'top_down')).toBe(41)
  })
  it('keeps label order and row mapping consistent', () => {
    for (const numbering of ['bottom_up', 'top_down'] as const) {
      uLabels(12, numbering).forEach((u, row) => expect(uToRow(u, 12, numbering)).toBe(row))
    }
  })
  it('spans a multi-unit range from its top-most row in either numbering', () => {
    expect(spanRows(10, 2, 42, 'bottom_up')).toEqual({ row: 31, rows: 2 })
    expect(spanRows(10, 2, 42, 'top_down')).toEqual({ row: 9, rows: 2 })
  })
  it('converts rows to y coordinates and total height', () => {
    expect(rowY(0)).toBe(GEOMETRY.padding)
    expect(rowY(3)).toBe(GEOMETRY.padding + 3 * GEOMETRY.rowHeight)
    expect(drawingHeight(42)).toBe(GEOMETRY.padding * 2 + 42 * GEOMETRY.rowHeight)
  })
})

describe('lanes and slot states', () => {
  it('full depth sits on both lanes, half depth only on its own', () => {
    expect(onLane('full', 'front')).toBe(true)
    expect(onLane('full', 'rear')).toBe(true)
    expect(onLane('front', 'front')).toBe(true)
    expect(onLane('front', 'rear')).toBe(false)
    expect(onLane('rear', 'front')).toBe(false)
  })
  it('marks free, device and reserved units per lane', () => {
    const slots = laneSlots(24, [placement({ start_u: 10, height_u: 2 })], [reservation({ start_u: 20, height_u: 2 })], 'front')
    expect(slots[0]).toBe('free')
    expect(slots[9]).toBe('device')
    expect(slots[10]).toBe('device')
    expect(slots[11]).toBe('free')
    expect(slots[19]).toBe('reserved')
    expect(slots[20]).toBe('reserved')
    expect(slots[21]).toBe('free')
  })
  it('ignores released or expired reservations', () => {
    const slots = laneSlots(24, [], [reservation({ status: 'released' }), reservation({ id: 'r2', status: 'expired', start_u: 5 })], 'front')
    expect(slots.every(s => s === 'free')).toBe(true)
  })
  it('a rear half-depth device leaves the front lane free but still counts against free_u', () => {
    const rear = placement({ face: 'rear', start_u: 4, height_u: 1 })
    expect(laneSlots(10, [rear], [], 'front')[3]).toBe('free')
    expect(laneSlots(10, [rear], [], 'rear')[3]).toBe('device')
    expect(freeOnBothLanes(10, [rear], [])).toBe(9)
  })
  it('device wins over a reservation on the same unit and lane', () => {
    const slots = laneSlots(10, [placement({ start_u: 3, height_u: 1 })], [reservation({ start_u: 3, height_u: 1 })], 'front')
    expect(slots[2]).toBe('device')
  })
})

describe('lane layout', () => {
  const rack = { height_u: 42, numbering: 'bottom_up' as const }
  it('draws a full-depth device on both faces', () => {
    const items = [placement({ face: 'full' })]
    expect(layoutLane(rack, items, [], 'front').devices).toHaveLength(1)
    expect(layoutLane(rack, items, [], 'rear').devices).toHaveLength(1)
    expect(layoutLane(rack, items, [], 'front').devices[0]?.fullDepth).toBe(true)
  })
  it('draws a half-depth device only on its lane and a ghost on the other', () => {
    const items = [placement({ face: 'rear' })]
    const front = layoutLane(rack, items, [], 'front')
    const rear = layoutLane(rack, items, [], 'rear')
    expect(front.devices).toHaveLength(0)
    expect(front.ghosts).toHaveLength(1)
    expect(rear.devices).toHaveLength(1)
    expect(rear.ghosts).toHaveLength(0)
    expect(rear.devices[0]?.fullDepth).toBe(false)
  })
  it('places the block at the right y and height in both numberings', () => {
    const items = [placement({ start_u: 10, height_u: 2 })]
    const up = layoutLane(rack, items, [], 'front').devices[0]
    expect(up?.y).toBe(rowY(31))
    expect(up?.height).toBe(2 * GEOMETRY.rowHeight)
    const down = layoutLane({ height_u: 42, numbering: 'top_down' }, items, [], 'front').devices[0]
    expect(down?.y).toBe(rowY(9))
  })
  it('keeps reservations separate from devices and from blank rows', () => {
    const l = layoutLane(rack, [placement({})], [reservation({})], 'front')
    expect(l.reservations).toHaveLength(1)
    expect(l.rows.filter(r => r.state === 'reserved')).toHaveLength(2)
    expect(l.rows.filter(r => r.state === 'device')).toHaveLength(2)
    expect(l.rows.filter(r => r.state === 'free')).toHaveLength(38)
  })
})

describe('labels and text', () => {
  it('formats unit ranges', () => {
    expect(unitRange(5, 1)).toBe('U5')
    expect(unitRange(5, 3)).toBe('U5 sampai U7')
  })
  it('truncates long names with an ellipsis', () => {
    expect(truncate('abc', 5)).toBe('abc')
    expect(truncate('abcdefghij', 5)).toBe('abcd…')
  })
  it('shows lifecycle as text and folds it into one-unit titles', () => {
    expect(placementText(placement({ height_u: 1 })).title).toContain('Aktif')
    expect(placementText(placement({ height_u: 1 })).sub).toBeNull()
    const two = placementText(placement({ height_u: 2, lifecycle: 'maintenance' }))
    expect(two.title).toBe('srv-01')
    expect(two.sub).toContain('Pemeliharaan')
  })
  it('computes utilization without going negative', () => {
    expect(utilization({ height_u: 42, used_u: 10, reserved_u: 4 })).toEqual({ used: 10, reserved: 4, free: 28 })
    expect(utilization({ height_u: 4, used_u: 4, reserved_u: 2 }).free).toBe(0)
  })
})
