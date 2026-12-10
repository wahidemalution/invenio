import { faceLabel } from './elevation'

export interface PlacementConflict {
  face: string
  start_u: number
  end_u: number
  device_id?: string
  device_name?: string
  reservation_reason?: string
}

/** Reads the `conflicts` array from a rack_occupied error. Anything malformed is skipped, never invented. */
export function parseConflicts(details: Record<string, unknown> | undefined): PlacementConflict[] {
  const raw = details?.conflicts
  if (!Array.isArray(raw)) return []
  const out: PlacementConflict[] = []
  for (const c of raw) {
    if (typeof c !== 'object' || c === null) continue
    const o = c as Record<string, unknown>
    if (typeof o.start_u !== 'number' || typeof o.end_u !== 'number') continue
    out.push({
      face: typeof o.face === 'string' ? o.face : 'full',
      start_u: o.start_u, end_u: o.end_u,
      device_id: typeof o.device_id === 'string' ? o.device_id : undefined,
      device_name: typeof o.device_name === 'string' ? o.device_name : undefined,
      reservation_reason: typeof o.reservation_reason === 'string' ? o.reservation_reason : undefined
    })
  }
  return out
}

/** One readable line per conflict: which units, which face, and what holds them. */
export function conflictText(c: PlacementConflict): string {
  const units = c.start_u === c.end_u ? `U${c.start_u}` : `U${c.start_u} sampai U${c.end_u}`
  const who = c.device_name ? `perangkat ${c.device_name}` : c.reservation_reason ? `reservasi "${c.reservation_reason}"` : 'penghuni yang tidak diketahui'
  const face = (faceLabel[c.face] ?? c.face).toLowerCase()
  return `${units}, sisi ${face}: dipakai oleh ${who}`
}
