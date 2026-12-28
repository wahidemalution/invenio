import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { errorText } from '@/features/auth/messages'
import { api, type Page, type Room, type Site, type DeviceType } from '@/api/client'
import { can, useSession } from '@/features/auth/session'
import { Status, type Tone } from '@/components/status/Status'
import { lifecycleLabel } from './elevation'

export const NONE = '—'

/** Follows next_cursor until the collection is complete. Reference lists are small (hundreds at most). */
export async function fetchAll<T>(load: (cursor?: string) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = []
  let cursor: string | undefined
  for (let i = 0; i < 50; i++) {
    const page = await load(cursor)
    items.push(...page.items)
    if (!page.next_cursor) break
    cursor = page.next_cursor
  }
  return items
}

export const useSites = () => useQuery<Site[]>({ queryKey: ['sites', 'all'], queryFn: () => fetchAll(c => api.sites(c)) })
export const useRooms = (siteId?: string) => useQuery<Room[]>({ queryKey: ['rooms', siteId ?? 'all'], queryFn: () => fetchAll(c => api.rooms(siteId, c)) })
export const useDeviceTypes = () => useQuery<DeviceType[]>({ queryKey: ['device-types'], queryFn: () => fetchAll(c => api.deviceTypes(c)) })

/** Permission check for the current session. The API enforces the same rule. */
export function usePermission() {
  const { data: me } = useSession()
  return {
    /** Holds the permission for this site (or globally when no site is given). */
    can: (permission: string, siteId?: string) => can(me, permission, siteId),
    /** Holds the permission across every site; needed for site and device type creation. */
    global: (permission: string) => !!me?.permissions.find(p => p.permission === permission)?.all_sites
  }
}

// Threshold: installed, waiting for its hostname.
const lifecycleTone: Record<string, Tone> = { planned: 'unknown', threshold: 'warning', active: 'healthy', offline: 'critical', decommissioned: 'critical' }
export function LifecycleStatus({ value }: { value: string }) {
  return <Status tone={lifecycleTone[value] ?? 'unknown'}>{lifecycleLabel[value] ?? value}</Status>
}

export function orNone(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === '' ? NONE : String(value)
}

/** Query-state wrapper used by every data view: loading, error with retry, empty, then data. */
export function QueryState({ query, what, emptyText, isEmpty, children }: {
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }
  what: string
  emptyText: string
  isEmpty: boolean
  children: ReactNode
}) {
  if (query.isPending) return <p className="empty" role="status">Loading {what}…</p>
  if (query.isError) return <div className="empty" role="alert">{errorText(query.error)} <Button variant="link" onClick={() => void query.refetch()}>Try again</Button></div>
  if (isEmpty) return <p className="empty">{emptyText}</p>
  return <>{children}</>
}
