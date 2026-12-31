import type { components } from '@/api/schema.gen'

type S = components['schemas']

export type FieldErrors = Record<string, string>
export type Validation<T> = { ok: true; value: T } | { ok: false; errors: FieldErrors }

const blankToNull = (v: string) => v.trim() === '' ? null : v.trim()

/** Whole number from a text input; null when blank, NaN when not a whole number. */
export function wholeNumber(raw: string): number | null {
  const t = raw.trim()
  if (t === '') return null
  return /^\d+$/.test(t) ? Number(t) : Number.NaN
}

function tooLong(errors: FieldErrors, key: string, value: string, max: number, label: string) {
  if ([...value.trim()].length > max) errors[key] = `${label} must not exceed ${max} characters.`
}

export interface DeviceFormValues {
  site_id: string; type_id: string; name: string; asset_tag: string; serial_number: string
  serial_verified: boolean; owner_label: string; mounting_note: string; notes: string
}

export const emptyDeviceForm: DeviceFormValues = {
  site_id: '', type_id: '', name: '', asset_tag: '', serial_number: '', serial_verified: false,
  owner_label: '', mounting_note: '', notes: ''
}

export function validateDevice(v: DeviceFormValues, mode: 'create' | 'edit'): Validation<S['CreateDeviceRequest']> {
  const errors: FieldErrors = {}
  if (mode === 'create' && !v.site_id) errors.site_id = 'Select a site.'
  if (mode === 'create' && !v.type_id) errors.type_id = 'Select a device type.'
  if (!v.name.trim()) errors.name = 'Device name is required.'
  tooLong(errors, 'name', v.name, 200, 'Name')
  tooLong(errors, 'asset_tag', v.asset_tag, 64, 'Asset tag')
  tooLong(errors, 'serial_number', v.serial_number, 128, 'Serial number')
  tooLong(errors, 'owner_label', v.owner_label, 200, 'Owner')
  tooLong(errors, 'mounting_note', v.mounting_note, 500, 'Mounting notes')
  tooLong(errors, 'notes', v.notes, 2000, 'Notes')
  if (v.serial_verified && !v.serial_number.trim()) errors.serial_number = 'Serial number is required before it can be marked as verified.'
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      site_id: v.site_id, type_id: v.type_id, name: v.name.trim(), asset_tag: blankToNull(v.asset_tag), serial_number: blankToNull(v.serial_number),
      serial_verified: v.serial_verified, owner_label: blankToNull(v.owner_label),
      mounting_note: blankToNull(v.mounting_note), notes: blankToNull(v.notes)
    }
  }
}

export interface RackFormValues {
  room_id: string; code: string; name: string; height_u: string; rated_current_a: string
  width_mm: string; depth_mm: string; numbering: 'bottom_up' | 'top_down'
}

/** A decimal written with a comma or a dot; empty is null, anything else unreadable is NaN. */
export function decimalNumber(raw: string): number | null {
  const t = raw.trim().replace(',', '.')
  if (t === '') return null
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN
}

export function validateRack(v: RackFormValues, mode: 'create' | 'edit'): Validation<{
  room_id: string; code: string; name: string; height_u: number; rated_current_a: number | null
  width_mm: number | null; depth_mm: number | null; numbering: 'bottom_up' | 'top_down'
}> {
  const errors: FieldErrors = {}
  if (mode === 'create' && !v.room_id) errors.room_id = 'Select a room.'
  if (mode === 'create' && !v.code.trim()) errors.code = 'Rack code is required.'
  if (!v.name.trim()) errors.name = 'Rack name is required.'
  const height = wholeNumber(v.height_u)
  if (height === null || Number.isNaN(height) || height < 1 || height > 100) errors.height_u = 'Height must be a whole number from 1 to 100 U.'
  const amps = decimalNumber(v.rated_current_a)
  if (amps !== null && (Number.isNaN(amps) || amps <= 0 || amps > 1000)) errors.rated_current_a = 'Current limit must be greater than 0 and no more than 1,000 A, or left blank.'
  const width = wholeNumber(v.width_mm)
  if (width !== null && (Number.isNaN(width) || width < 1)) errors.width_mm = 'Width must be a positive whole number in mm.'
  const depth = wholeNumber(v.depth_mm)
  if (depth !== null && (Number.isNaN(depth) || depth < 1)) errors.depth_mm = 'Depth must be a positive whole number in mm.'
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      room_id: v.room_id, code: v.code.trim().toUpperCase(), name: v.name.trim(), height_u: height as number,
      rated_current_a: amps, width_mm: width, depth_mm: depth, numbering: v.numbering
    }
  }
}

export interface PlacementFormValues { rack_id: string; start_u: string; face: 'front' | 'rear' | 'full'; reason: string }

export function validatePlacement(v: PlacementFormValues): Validation<{ rack_id: string; start_u: number; face: 'front' | 'rear' | 'full'; reason: string }> {
  const errors: FieldErrors = {}
  if (!v.rack_id) errors.rack_id = 'Select the destination rack.'
  const start = wholeNumber(v.start_u)
  if (start === null || Number.isNaN(start) || start < 1) errors.start_u = 'Start U must be a whole number of at least 1.'
  if (!v.reason.trim()) errors.reason = 'Reason is required for the placement history.'
  tooLong(errors, 'reason', v.reason, 500, 'Reason')
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { rack_id: v.rack_id, start_u: start as number, face: v.face, reason: v.reason.trim() } }
}

export interface ReservationFormValues { start_u: string; height_u: string; face: 'front' | 'rear' | 'full'; reason: string; expires_at: string }

export function validateReservation(v: ReservationFormValues, rackHeight: number): Validation<S['CreateReservationRequest']> {
  const errors: FieldErrors = {}
  const start = wholeNumber(v.start_u)
  const size = wholeNumber(v.height_u)
  if (start === null || Number.isNaN(start) || start < 1) errors.start_u = 'Start U must be a whole number of at least 1.'
  if (size === null || Number.isNaN(size) || size < 1) errors.height_u = 'Height must be a whole number of at least 1.'
  if (!errors.start_u && !errors.height_u && (start as number) + (size as number) - 1 > rackHeight) errors.height_u = `The range exceeds the rack height (${rackHeight} U).`
  if (!v.reason.trim()) errors.reason = 'Reservation reason is required.'
  tooLong(errors, 'reason', v.reason, 500, 'Reason')
  let expires: string | null = null
  if (v.expires_at) {
    const d = new Date(v.expires_at)
    if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) errors.expires_at = 'Expiry time must be in the future.'
    else expires = d.toISOString()
  }
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { start_u: start as number, height_u: size as number, face: v.face, reason: v.reason.trim(), expires_at: expires } }
}

export interface TemplateRow { name: string; kind: string; speed_mbps: string }
export interface DeviceTypeFormValues {
  manufacturer: string; model: string; category: string; height_u: string; depth: string; notes: string; templates: TemplateRow[]
}

export const interfaceKinds = ['rj45', 'sfp', 'sfp_plus', 'sfp28', 'qsfp_plus', 'qsfp28', 'bmc', 'console', 'other'] as const

export function validateDeviceType(v: DeviceTypeFormValues, mode: 'create' | 'edit'): Validation<{
  manufacturer: string; model: string; category: string; height_u: number; depth: 'full' | 'half'; notes: string | null
  interface_templates: S['InterfaceTemplate'][]
}> {
  const errors: FieldErrors = {}
  if (mode === 'create' && !v.manufacturer.trim()) errors.manufacturer = 'Manufacturer is required.'
  tooLong(errors, 'manufacturer', v.manufacturer, 100, 'Manufacturer')
  if (!v.model.trim()) errors.model = 'Model is required.'
  tooLong(errors, 'model', v.model, 200, 'Model')
  tooLong(errors, 'notes', v.notes, 1000, 'Notes')
  const height = wholeNumber(v.height_u)
  if (height === null || Number.isNaN(height) || height > 100) errors.height_u = 'Height must be a whole number from 0 to 100 U. Enter 0 for 0U or non-rack devices.'
  const seen = new Set<string>()
  const templates: S['InterfaceTemplate'][] = []
  v.templates.forEach((t, i) => {
    const name = t.name.trim()
    const speed = wholeNumber(t.speed_mbps)
    if (!name) errors[`template_${i}`] = `Template ${i + 1}: name is required.`
    else if ([...name].length > 64) errors[`template_${i}`] = `Template ${i + 1}: name must not exceed 64 characters.`
    else if (seen.has(name.toLowerCase())) errors[`template_${i}`] = `Template ${i + 1}: name "${name}" is already in use.`
    else if (speed !== null && (Number.isNaN(speed) || speed < 1)) errors[`template_${i}`] = `Template ${i + 1}: speed must be a positive whole number in Mbps or left blank.`
    seen.add(name.toLowerCase())
    templates.push({ name, kind: t.kind as S['InterfaceTemplate']['kind'], speed_mbps: speed === null || Number.isNaN(speed) ? null : speed })
  })
  if (v.templates.length > 256) errors.templates = 'Maximum of 256 templates.'
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      manufacturer: v.manufacturer.trim(), model: v.model.trim(), category: v.category, height_u: height as number,
      depth: v.depth === 'half' ? 'half' : 'full', notes: blankToNull(v.notes), interface_templates: templates
    }
  }
}

/** "srv-09" and 3 give srv-09, srv-10, srv-11: the last number counts on and keeps its width. */
export function nameSeries(first: string, count: number): string[] {
  const at = /^(.*?)(\d+)(\D*)$/.exec(first)
  return Array.from({ length: count }, (_, i) => {
    if (i === 0 || !first.trim()) return first
    return at ? `${at[1]}${String(BigInt(at[2]!) + BigInt(i)).padStart(at[2]!.length, '0')}${at[3]}` : `${first}-${i + 1}`
  })
}
