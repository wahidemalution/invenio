import type { ElevationPlacement, Reservation } from '@/api/client'

export type Numbering = 'bottom_up' | 'top_down'
export type Lane = 'front' | 'rear'
export type FaceValue = 'front' | 'rear' | 'full'

export const GEOMETRY = { width: 360, labelWidth: 38, rowHeight: 24, padding: 4 } as const
/** Row heights on the rack page: 42 U in one screen, or larger for inspection. */
export const ROW_COMPACT = 16
export const ROW_EXPANDED = 26

/** Row index from the top (0) of the drawing for a U number. */
export function uToRow(u: number, heightU: number, numbering: Numbering): number {
  return numbering === 'bottom_up' ? heightU - u : u - 1
}

/** U labels in drawing order, top to bottom: 42..1 for bottom_up, 1..42 for top_down. */
export function uLabels(heightU: number, numbering: Numbering): number[] {
  return Array.from({ length: heightU }, (_, row) => (numbering === 'bottom_up' ? heightU - row : row + 1))
}

/** Top row and row count of a range that starts at U `startU` and spans `size` units. */
export function spanRows(startU: number, size: number, heightU: number, numbering: Numbering) {
  const first = uToRow(startU, heightU, numbering)
  const last = uToRow(startU + size - 1, heightU, numbering)
  return { row: Math.min(first, last), rows: size }
}

export const rowY = (row: number, rowHeight: number = GEOMETRY.rowHeight) => GEOMETRY.padding + row * rowHeight
export const drawingHeight = (heightU: number, rowHeight: number = GEOMETRY.rowHeight) => GEOMETRY.padding * 2 + heightU * rowHeight

/** A full-depth item sits on both lanes; a half-depth item only on its own lane. */
export function onLane(face: FaceValue, lane: Lane): boolean {
  return face === 'full' || face === lane
}

export type SlotState = 'free' | 'device' | 'reserved'

/** State of every unit (index u-1) on one lane. A device wins over a reservation. */
export function laneSlots(heightU: number, placements: Pick<ElevationPlacement, 'start_u' | 'height_u' | 'face'>[], reservations: Pick<Reservation, 'start_u' | 'height_u' | 'face' | 'status'>[], lane: Lane): SlotState[] {
  const slots: SlotState[] = Array.from({ length: heightU }, () => 'free')
  const mark = (start: number, size: number, state: SlotState) => {
    for (let u = start; u < start + size; u++) {
      if (u >= 1 && u <= heightU && slots[u - 1] !== 'device') slots[u - 1] = state
    }
  }
  for (const r of reservations) if (r.status === 'active' && onLane(r.face, lane)) mark(r.start_u, r.height_u, 'reserved')
  for (const p of placements) if (onLane(p.face, lane)) mark(p.start_u, p.height_u, 'device')
  return slots
}

/** Units free on both lanes; matches the API's free_u. */
export function freeOnBothLanes(heightU: number, placements: ElevationPlacement[], reservations: Reservation[]): number {
  const front = laneSlots(heightU, placements, reservations, 'front')
  const rear = laneSlots(heightU, placements, reservations, 'rear')
  return front.filter((s, i) => s === 'free' && rear[i] === 'free').length
}

export interface DeviceBlock { kind: 'device'; y: number; height: number; item: ElevationPlacement; fullDepth: boolean }
export interface ReservationBlock { kind: 'reservation'; y: number; height: number; item: Reservation }
export interface GhostBlock { y: number; height: number; item: ElevationPlacement }

export interface LaneLayout {
  lane: Lane
  height: number
  rows: { u: number; y: number; state: SlotState }[]
  devices: DeviceBlock[]
  reservations: ReservationBlock[]
  /** Half-depth devices that live on the other lane; drawn faintly so the lane is not misread as fully free. */
  ghosts: GhostBlock[]
}

export function layoutLane(rack: { height_u: number; numbering: Numbering }, placements: ElevationPlacement[], reservations: Reservation[], lane: Lane, rowHeight: number = GEOMETRY.rowHeight): LaneLayout {
  const { height_u: h, numbering } = rack
  const slots = laneSlots(h, placements, reservations, lane)
  const rows = uLabels(h, numbering).map((u, row) => ({ u, y: rowY(row, rowHeight), state: slots[u - 1] as SlotState }))
  const block = (start: number, size: number) => {
    const span = spanRows(start, size, h, numbering)
    return { y: rowY(span.row, rowHeight), height: span.rows * rowHeight }
  }
  const devices: DeviceBlock[] = placements.filter(p => onLane(p.face, lane))
    .map(item => ({ kind: 'device', item, fullDepth: item.face === 'full', ...block(item.start_u, item.height_u) }))
  const resv: ReservationBlock[] = reservations.filter(r => r.status === 'active' && onLane(r.face, lane))
    .map(item => ({ kind: 'reservation', item, ...block(item.start_u, item.height_u) }))
  const ghosts: GhostBlock[] = placements.filter(p => !onLane(p.face, lane)).map(item => ({ item, ...block(item.start_u, item.height_u) }))
  return { lane, height: drawingHeight(h, rowHeight), rows, devices, reservations: resv, ghosts }
}

/** Device status (ADR-0017): follows installation and hostname; offline is set by an operator. */
export const lifecycleLabel: Record<string, string> = {
  planned: 'Planned', threshold: 'Threshold', active: 'Active', offline: 'Offline', decommissioned: 'Decommissioned'
}
export const faceLabel: Record<string, string> = { front: 'Front', rear: 'Rear', full: 'Full (front and rear)' }
export const categoryLabel: Record<string, string> = { server: 'Server', switch: 'Switch', pdu: 'PDU', storage: 'Storage', other: 'Other' }

/** "U12" or "U12 to U14" in the rack's own numbering. */
export function unitRange(startU: number, size: number): string {
  return size <= 1 ? `U${startU}` : `U${startU} to U${startU + size - 1}`
}

/** Face in a sentence: "front face", "rear face" or "front and rear faces". */
export function faceWords(face: string): string {
  if (face === 'front') return 'front face'
  if (face === 'rear') return 'rear face'
  if (face === 'full') return 'front and rear faces'
  return `${face} face`
}

export function truncate(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : chars.slice(0, Math.max(1, max - 1)).join('') + '…'
}

/** Text drawn inside a placement block. One-unit blocks fold the lifecycle into the title line. */
export function placementText(p: ElevationPlacement, maxChars = 34): { title: string; sub: string | null } {
  const lifecycle = lifecycleLabel[p.lifecycle] ?? p.lifecycle
  if (p.height_u <= 1) return { title: truncate(`${p.device_name} · ${lifecycle}`, maxChars), sub: null }
  return { title: truncate(p.device_name, maxChars), sub: truncate(`${p.manufacturer_name} ${p.type_model} · ${lifecycle}`, maxChars + 6) }
}

export function placementLabel(p: ElevationPlacement): string {
  return `${p.device_name}, ${p.manufacturer_name} ${p.type_model}, ${lifecycleLabel[p.lifecycle] ?? p.lifecycle}, ${unitRange(p.start_u, p.height_u)}, ${faceWords(p.face)}`
}

export interface Utilization { used: number; reserved: number; free: number }
/** Free is derived from the rack counters; nothing is guessed when counters disagree. */
export function utilization(r: { height_u: number; used_u: number; reserved_u: number }): Utilization {
  return { used: r.used_u, reserved: r.reserved_u, free: Math.max(0, r.height_u - r.used_u - r.reserved_u) }
}
