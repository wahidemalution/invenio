import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import { errorText } from '@/features/auth/messages'
import { conflictText, parseConflicts } from './conflicts'

const err = (code: string, status = 409, field?: string) => new ApiError(status, code, 'Raw server message', 'req-1', field)

describe('inventory error codes', () => {
  const codes = [
    'rack_occupied', 'rack_out_of_bounds', 'stale_version', 'rack_has_occupancy', 'rack_not_empty', 'placement_release_required', 'face_not_allowed',
    'site_mismatch', 'device_not_rackable', 'device_type_in_use', 'reservation_not_active', 'asset_tag_taken', 'rack_code_taken', 'import_expired',
    'device_not_installed', 'hostname_taken', 'device_site_locked'
  ]
  it.each(codes)('%s maps to curated English text, not the raw code or server text', code => {
    const text = errorText(err(code))
    expect(text).not.toContain(code)
    expect(text).not.toContain('Raw server message')
    expect(text.length).toBeGreaterThan(20)
  })
  it('tells the user to reload on a stale version while keeping their input', () => {
    expect(errorText(err('stale_version'))).toMatch(/Reload/)
    expect(errorText(err('stale_version'))).toMatch(/form input will be retained/)
  })
  it('names the blockers of a site change', () => {
    const e = new ApiError(409, 'device_site_locked', 'Raw server message', 'req-1', undefined, { blockers: ['BMC registration', 'IP addresses'] })
    expect(errorText(e)).toBe('The device cannot change site yet. Remove these first: BMC registration, IP addresses.')
  })
  it('maps validation_failed by field', () => {
    expect(errorText(err('validation_failed', 422, 'expires_at'))).toMatch(/future/)
    expect(errorText(err('validation_failed', 422, 'face'))).toMatch(/Face/)
  })
  it('falls back to the code for unknown errors and never shows the raw server message', () => {
    expect(errorText(err('something_new'))).toBe('Request failed (something_new).')
    expect(errorText(err('something_new'))).not.toContain('Raw server message')
  })
  it('adds the request ID to server errors only', () => {
    expect(errorText(err('internal_error', 500))).toBe('A server error occurred. Request ID: req-1')
    expect(errorText(err('rack_occupied'))).not.toContain('req-1')
    expect(errorText(new Error('boom'))).toBe('An unexpected error occurred.')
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
    expect(conflictText(a!)).toBe('U10 to U11, front and rear faces: occupied by device srv-09')
    expect(conflictText(b!)).toBe('U12, front face: occupied by reservation "Pengadaan Q1"')
  })
})
