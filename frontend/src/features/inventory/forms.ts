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
  if ([...value.trim()].length > max) errors[key] = `${label} maksimal ${max} karakter.`
}

export interface DeviceFormValues {
  site_id: string; type_id: string; name: string; asset_tag: string; serial_number: string
  serial_verified: boolean; lifecycle: string; owner_label: string; mounting_note: string; notes: string
}

export const emptyDeviceForm: DeviceFormValues = {
  site_id: '', type_id: '', name: '', asset_tag: '', serial_number: '', serial_verified: false,
  lifecycle: 'planned', owner_label: '', mounting_note: '', notes: ''
}

const editableLifecycles = ['planned', 'active', 'maintenance']

export function validateDevice(v: DeviceFormValues, mode: 'create' | 'edit'): Validation<S['CreateDeviceRequest']> {
  const errors: FieldErrors = {}
  if (mode === 'create' && !v.site_id) errors.site_id = 'Pilih site.'
  if (mode === 'create' && !v.type_id) errors.type_id = 'Pilih tipe perangkat.'
  if (!v.name.trim()) errors.name = 'Nama perangkat wajib diisi.'
  tooLong(errors, 'name', v.name, 200, 'Nama')
  tooLong(errors, 'asset_tag', v.asset_tag, 64, 'Asset tag')
  tooLong(errors, 'serial_number', v.serial_number, 128, 'Nomor seri')
  tooLong(errors, 'owner_label', v.owner_label, 200, 'Pemilik')
  tooLong(errors, 'mounting_note', v.mounting_note, 500, 'Catatan pemasangan')
  tooLong(errors, 'notes', v.notes, 2000, 'Catatan')
  if (!editableLifecycles.includes(v.lifecycle)) errors.lifecycle = 'Siklus hidup harus direncanakan, aktif, atau pemeliharaan.'
  if (v.serial_verified && !v.serial_number.trim()) errors.serial_number = 'Nomor seri harus diisi sebelum ditandai terverifikasi.'
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      site_id: v.site_id, type_id: v.type_id, name: v.name.trim(), asset_tag: blankToNull(v.asset_tag), serial_number: blankToNull(v.serial_number),
      serial_verified: v.serial_verified, lifecycle: v.lifecycle as 'planned', owner_label: blankToNull(v.owner_label),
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
  if (mode === 'create' && !v.room_id) errors.room_id = 'Pilih ruangan.'
  if (mode === 'create' && !v.code.trim()) errors.code = 'Kode rack wajib diisi.'
  if (!v.name.trim()) errors.name = 'Nama rack wajib diisi.'
  const height = wholeNumber(v.height_u)
  if (height === null || Number.isNaN(height) || height < 1 || height > 100) errors.height_u = 'Tinggi harus bilangan bulat 1 sampai 100 U.'
  const amps = decimalNumber(v.rated_current_a)
  if (amps !== null && (Number.isNaN(amps) || amps <= 0 || amps > 1000)) errors.rated_current_a = 'Batas arus harus angka di atas 0 sampai 1000 A, atau kosongkan.'
  const width = wholeNumber(v.width_mm)
  if (width !== null && (Number.isNaN(width) || width < 1)) errors.width_mm = 'Lebar harus bilangan bulat positif dalam mm.'
  const depth = wholeNumber(v.depth_mm)
  if (depth !== null && (Number.isNaN(depth) || depth < 1)) errors.depth_mm = 'Kedalaman harus bilangan bulat positif dalam mm.'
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
  if (!v.rack_id) errors.rack_id = 'Pilih rack tujuan.'
  const start = wholeNumber(v.start_u)
  if (start === null || Number.isNaN(start) || start < 1) errors.start_u = 'U awal harus bilangan bulat mulai dari 1.'
  if (!v.reason.trim()) errors.reason = 'Alasan wajib diisi untuk jejak riwayat.'
  tooLong(errors, 'reason', v.reason, 500, 'Alasan')
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { rack_id: v.rack_id, start_u: start as number, face: v.face, reason: v.reason.trim() } }
}

export interface ReservationFormValues { start_u: string; height_u: string; face: 'front' | 'rear' | 'full'; reason: string; expires_at: string }

export function validateReservation(v: ReservationFormValues, rackHeight: number): Validation<S['CreateReservationRequest']> {
  const errors: FieldErrors = {}
  const start = wholeNumber(v.start_u)
  const size = wholeNumber(v.height_u)
  if (start === null || Number.isNaN(start) || start < 1) errors.start_u = 'U awal harus bilangan bulat mulai dari 1.'
  if (size === null || Number.isNaN(size) || size < 1) errors.height_u = 'Tinggi harus bilangan bulat mulai dari 1.'
  if (!errors.start_u && !errors.height_u && (start as number) + (size as number) - 1 > rackHeight) errors.height_u = `Rentang melewati tinggi rack (${rackHeight} U).`
  if (!v.reason.trim()) errors.reason = 'Alasan reservasi wajib diisi.'
  tooLong(errors, 'reason', v.reason, 500, 'Alasan')
  let expires: string | null = null
  if (v.expires_at) {
    const d = new Date(v.expires_at)
    if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) errors.expires_at = 'Waktu kedaluwarsa harus di masa depan.'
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
  if (mode === 'create' && !v.manufacturer.trim()) errors.manufacturer = 'Produsen wajib diisi.'
  tooLong(errors, 'manufacturer', v.manufacturer, 100, 'Produsen')
  if (!v.model.trim()) errors.model = 'Model wajib diisi.'
  tooLong(errors, 'model', v.model, 200, 'Model')
  tooLong(errors, 'notes', v.notes, 1000, 'Catatan')
  const height = wholeNumber(v.height_u)
  if (height === null || Number.isNaN(height) || height > 100) errors.height_u = 'Tinggi harus bilangan bulat 0 sampai 100 U. Isi 0 untuk perangkat 0U atau non-rack.'
  const seen = new Set<string>()
  const templates: S['InterfaceTemplate'][] = []
  v.templates.forEach((t, i) => {
    const name = t.name.trim()
    const speed = wholeNumber(t.speed_mbps)
    if (!name) errors[`template_${i}`] = `Template ${i + 1}: nama wajib diisi.`
    else if ([...name].length > 64) errors[`template_${i}`] = `Template ${i + 1}: nama maksimal 64 karakter.`
    else if (seen.has(name.toLowerCase())) errors[`template_${i}`] = `Template ${i + 1}: nama "${name}" sudah dipakai.`
    else if (speed !== null && (Number.isNaN(speed) || speed < 1)) errors[`template_${i}`] = `Template ${i + 1}: kecepatan harus bilangan bulat positif dalam Mbps, atau kosong.`
    seen.add(name.toLowerCase())
    templates.push({ name, kind: t.kind as S['InterfaceTemplate']['kind'], speed_mbps: speed === null || Number.isNaN(speed) ? null : speed })
  })
  if (v.templates.length > 256) errors.templates = 'Maksimal 256 template.'
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      manufacturer: v.manufacturer.trim(), model: v.model.trim(), category: v.category, height_u: height as number,
      depth: v.depth === 'half' ? 'half' : 'full', notes: blankToNull(v.notes), interface_templates: templates
    }
  }
}
