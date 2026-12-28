import { describe, expect, it } from 'vitest'
import {
  emptyDeviceForm, validateDevice, validateDeviceType, validatePlacement, validateRack, validateReservation, wholeNumber, type RackFormValues
} from './forms'

describe('wholeNumber', () => {
  it('distinguishes blank, valid and invalid input', () => {
    expect(wholeNumber('')).toBeNull()
    expect(wholeNumber(' 42 ')).toBe(42)
    expect(Number.isNaN(wholeNumber('4.5'))).toBe(true)
    expect(Number.isNaN(wholeNumber('-1'))).toBe(true)
    expect(Number.isNaN(wholeNumber('abc'))).toBe(true)
  })
})

describe('validateDevice', () => {
  const valid = { ...emptyDeviceForm, site_id: 's1', type_id: 't1', name: ' srv-01 ' }
  it('accepts a minimal device and turns blanks into null, never empty strings', () => {
    const r = validateDevice(valid, 'create')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.name).toBe('srv-01')
      expect(r.value.asset_tag).toBeNull()
      expect(r.value.serial_number).toBeNull()
      expect(r.value.notes).toBeNull()
    }
  })
  it('requires site, type and name on create', () => {
    const r = validateDevice(emptyDeviceForm, 'create')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['name', 'site_id', 'type_id'])
  })
  it('does not require site or type when editing', () => {
    expect(validateDevice({ ...emptyDeviceForm, name: 'x' }, 'edit').ok).toBe(true)
  })
  it('rejects a verified serial without a serial number', () => {
    const r = validateDevice({ ...valid, serial_verified: true }, 'create')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.serial_number).toMatch(/Serial number/)
  })
  it('enforces length limits', () => {
    const r = validateDevice({ ...valid, name: 'a'.repeat(201), asset_tag: 'b'.repeat(65) }, 'create')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['asset_tag', 'name'])
  })
  it('never sends a status: it follows installation and hostname (ADR-0017)', () => {
    const r = validateDevice(valid, 'create')
    expect(r.ok && 'lifecycle' in r.value).toBe(false)
  })
})

describe('validateRack', () => {
  const base: RackFormValues = { room_id: 'r1', code: ' a01 ', name: 'Rack A01', height_u: '42', rated_current_a: '', width_mm: '', depth_mm: '', numbering: 'bottom_up' }
  it('uppercases the code and keeps an empty rating as null, not 0', () => {
    const r = validateRack(base, 'create')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.code).toBe('A01')
      expect(r.value.rated_current_a).toBeNull()
    }
  })
  it('rejects heights outside 1..100', () => {
    for (const height_u of ['0', '101', 'x', '']) expect(validateRack({ ...base, height_u }, 'create').ok).toBe(false)
  })
  it('reads the ampere limit with a comma or a dot, and refuses 0, over 1000 or text', () => {
    for (const [raw, want] of [['16', 16], ['16,5', 16.5], [' 32.5 ', 32.5]] as const) {
      const r = validateRack({ ...base, rated_current_a: raw }, 'create')
      expect(r.ok && r.value.rated_current_a).toBe(want)
    }
    for (const raw of ['0', '-1', '1001', 'x', '1,2,3']) {
      const r = validateRack({ ...base, rated_current_a: raw }, 'create')
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.errors.rated_current_a).toBe('Current limit must be greater than 0 and no more than 1,000 A, or left blank.')
    }
  })
  it('requires a room and code on create only', () => {
    expect(validateRack({ ...base, room_id: '', code: '' }, 'create').ok).toBe(false)
    expect(validateRack({ ...base, room_id: '', code: '' }, 'edit').ok).toBe(true)
  })
})

describe('validatePlacement and validateReservation', () => {
  it('requires rack, a positive start U and a reason', () => {
    expect(validatePlacement({ rack_id: '', start_u: '0', face: 'full', reason: '' }).ok).toBe(false)
    const ok = validatePlacement({ rack_id: 'k', start_u: '12', face: 'front', reason: ' relocated ' })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.value).toEqual({ rack_id: 'k', start_u: 12, face: 'front', reason: 'relocated' })
  })
  it('keeps a reservation inside the rack height', () => {
    const base = { start_u: '42', height_u: '2', face: 'full' as const, reason: 'uji', expires_at: '' }
    expect(validateReservation(base, 42).ok).toBe(false)
    expect(validateReservation({ ...base, start_u: '41' }, 42).ok).toBe(true)
  })
  it('rejects a past expiry and sends ISO time for a future one', () => {
    const base = { start_u: '1', height_u: '1', face: 'full' as const, reason: 'uji', expires_at: '2000-01-01T00:00' }
    expect(validateReservation(base, 42).ok).toBe(false)
    const future = validateReservation({ ...base, expires_at: '2999-01-01T00:00' }, 42)
    expect(future.ok).toBe(true)
    if (future.ok) expect(future.value.expires_at).toMatch(/^2999-/)
  })
})

describe('validateDeviceType', () => {
  const base = { manufacturer: 'Contoh', model: 'M1', category: 'server', height_u: '2', depth: 'full', notes: '', templates: [] }
  it('accepts 0U types and blank speeds as null', () => {
    const r = validateDeviceType({ ...base, height_u: '0', templates: [{ name: 'eth0', kind: 'rj45', speed_mbps: '' }] }, 'create')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.height_u).toBe(0)
      expect(r.value.interface_templates[0]?.speed_mbps).toBeNull()
    }
  })
  it('flags duplicate and empty interface names with the row number', () => {
    const r = validateDeviceType({ ...base, templates: [{ name: 'eth0', kind: 'rj45', speed_mbps: '1000' }, { name: 'ETH0', kind: 'rj45', speed_mbps: '' }, { name: ' ', kind: 'bmc', speed_mbps: '' }] }, 'create')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.errors.template_1).toMatch(/Template 2/)
      expect(r.errors.template_2).toMatch(/name is required/)
    }
  })
  it('requires a manufacturer only on create', () => {
    expect(validateDeviceType({ ...base, manufacturer: '' }, 'create').ok).toBe(false)
    expect(validateDeviceType({ ...base, manufacturer: '' }, 'edit').ok).toBe(true)
  })
})
