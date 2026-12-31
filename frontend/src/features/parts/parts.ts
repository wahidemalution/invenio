import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api, ApiError, type Part, type PartHistoryEntry, type PartKind, type PartStatus, type PartType, type Vendor } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { fetchAll } from '@/features/inventory/shared'

export const usePartTypes = () => useQuery<PartType[]>({ queryKey: ['part-types'], queryFn: () => fetchAll(c => api.partTypes(c)) })
export const useVendors = () => useQuery<Vendor[]>({ queryKey: ['vendors'], queryFn: () => fetchAll(c => api.vendors(c)) })

export const partKindLabel: Record<PartKind, string> = {
  disk: 'Disk', memory: 'Memory', psu: 'PSU', cpu: 'CPU', nic: 'Network card', raid: 'RAID controller', gpu: 'GPU', transceiver: 'Transceiver', other: 'Other'
}
export const partStatusLabel: Record<PartStatus, string> = { installed: 'Installed', spare: 'Spare', repair: 'In repair', retired: 'Retired' }
export const partStatusTone: Record<PartStatus, Tone> = { installed: 'healthy', spare: 'unknown', repair: 'warning', retired: 'unknown' }
export const mediaLabel: Record<string, string> = { ssd: 'SSD', hdd: 'HDD', nvme: 'NVMe' }
/** Where a removed part can go. */
export const removedTo = (['spare', 'repair', 'retired'] as const).map(value => ({ value, label: partStatusLabel[value] }))
export const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }))

export const hasCapacity = (k: PartKind) => k === 'disk' || k === 'memory' || k === 'gpu'

type Described = Pick<Part, 'manufacturer' | 'model' | 'capacity_gb' | 'media' | 'speed_mts' | 'power_w'>
export const modelText = (p: Pick<Part, 'manufacturer' | 'model'>) => `${p.manufacturer} ${p.model}`
export const specText = (p: Described) => [p.capacity_gb && `${p.capacity_gb} GB`, p.media && mediaLabel[p.media], p.speed_mts && `${p.speed_mts} MT/s`, p.power_w && `${p.power_w} W`].filter(Boolean).join(' ')
/** "Samsung PM883 · 960 GB SSD" */
export const describePart = (p: Described) => [modelText(p), specText(p)].filter(Boolean).join(' · ')
/** Adds the part number, which tells apart types that are otherwise the same. */
export const typeLabel = (p: Described & Pick<Part, 'part_number'>) => [describePart(p), p.part_number].filter(Boolean).join(' · ')

/** What a part is called in titles and buttons. */
export const partName = (p: Pick<Part, 'serial_number' | 'kind' | 'slot'>) => p.serial_number ?? `${partKindLabel[p.kind]} without serial number${p.slot ? ` (${p.slot})` : ''}`

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
export const bySlot = (a: Part, b: Part) => a.slot === null || b.slot === null ? Number(a.slot === null) - Number(b.slot === null) : collator.compare(a.slot, b.slot)

function place(status: string, device: string | null, slot: string | null, site: string | null) {
  const where = device ? ` in ${[device, slot].filter(Boolean).join(', ')}` : ''
  return `${(partStatusLabel[status as PartStatus] ?? status)}${where}${site ? ` (${site})` : ''}`
}
export function historyText(e: PartHistoryEntry): string {
  const to = place(e.to_status, e.to_device_name, e.to_slot, e.to_site_code)
  return e.from_status === null ? `Recorded as ${to[0]!.toLowerCase()}${to.slice(1)}` : to
}
export const historyFrom = (e: PartHistoryEntry) => e.from_status === null ? null : place(e.from_status, e.from_device_name, e.from_slot, e.from_site_code)

export function partError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'part_serial_taken') {
    const d = (err.details ?? {}) as Record<string, string | null | undefined>
    if (d.serial_number && d.status) {
      const at = place(d.status, d.device_name ?? null, d.slot ?? null, d.site_code ?? null)
      return `Serial number ${d.serial_number} is already recorded: ${at[0]!.toLowerCase()}${at.slice(1)}.`
    }
    if (d.serial_number) return `Serial number ${d.serial_number} is already recorded.`
  }
  return errorText(err)
}

export function refreshParts(client: QueryClient) {
  for (const k of ['parts', 'part-history', 'part-types', 'vendors']) void client.invalidateQueries({ queryKey: [k] })
}

/** Days until the warranty ends, counted in calendar days; negative once it is over. */
export function warrantyDays(until: string, today = new Date()): number {
  return Math.round((Date.parse(until) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000)
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso))
}
