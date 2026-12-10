import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import { errorText } from '@/features/auth/messages'
import { conflictText, parseConflicts } from './conflicts'

const err = (code: string, status = 409, field?: string) => new ApiError(status, code, 'English server text', 'req-1', field)

describe('inventory error codes', () => {
  const codes = [
    'rack_occupied', 'rack_out_of_bounds', 'stale_version', 'rack_has_occupancy', 'rack_not_empty', 'placement_release_required', 'face_not_allowed',
    'site_mismatch', 'device_not_rackable', 'device_type_in_use', 'reservation_not_active', 'asset_tag_taken', 'rack_code_taken', 'import_expired'
  ]
  it.each(codes)('%s maps to Indonesian text, not the raw code or server text', code => {
    const text = errorText(err(code))
    expect(text).not.toContain(code)
    expect(text).not.toContain('English server text')
    expect(text.length).toBeGreaterThan(20)
  })
  it('tells the user to reload on a stale version while keeping their input', () => {
    expect(errorText(err('stale_version'))).toMatch(/Muat ulang/)
    expect(errorText(err('stale_version'))).toMatch(/tetap/)
  })
  it('maps validation_failed by field', () => {
    expect(errorText(err('validation_failed', 422, 'expires_at'))).toMatch(/masa depan/)
    expect(errorText(err('validation_failed', 422, 'face'))).toMatch(/Sisi/)
  })
  it('falls back to the code for unknown errors and never shows an English message', () => {
    expect(errorText(err('something_new'))).toBe('Permintaan gagal (something_new).')
  })
})

describe('conflicts from rack_occupied details', () => {
  const details = { conflicts: [
    { face: 'full', start_u: 10, end_u: 11, device_id: 'd1', device_name: 'srv-09' },
    { face: 'front', start_u: 12, end_u: 12, reservation_reason: 'Pengadaan Q1' },
    { nonsense: true }, null
  ] }
  it('parses valid entries and skips malformed ones', () => {
    const list = parseConflicts(details)
    expect(list).toHaveLength(2)
    expect(parseConflicts(undefined)).toEqual([])
    expect(parseConflicts({ conflicts: 'x' })).toEqual([])
  })
  it('says which units and who holds them', () => {
    const [a, b] = parseConflicts(details)
    expect(conflictText(a!)).toBe('U10 sampai U11, sisi penuh (depan dan belakang): dipakai oleh perangkat srv-09')
    expect(conflictText(b!)).toBe('U12, sisi depan: dipakai oleh reservasi "Pengadaan Q1"')
  })
})
