import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'

/** Formats a UTC instant in the configured display zone; invalid or missing is "—". */
export function formatTime(iso: string | null | undefined, timeZone = 'Asia/Jakarta') {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short'
  }).format(date)
}

/** Value for a datetime-local input showing the instant in the given zone. */
export function isoToZoned(date: Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone
  }).formatToParts(date).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** UTC instant of a datetime-local value read in the given zone, not the browser's. */
export function zonedToISO(local: string, timeZone: string): string | null {
  const wall = Date.parse(local + 'Z')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(local) || Number.isNaN(wall)) return null
  const offset = (t: number) => Date.parse(isoToZoned(new Date(t), timeZone) + 'Z') - t
  // The second pass settles instants next to a daylight-saving change.
  const first = wall - offset(wall)
  return new Date(wall - offset(first)).toISOString()
}

/** Display timezone from /api/v1/meta, falling back to the documented default. */
export function useDisplayTimezone() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: ({ signal }) => api.meta(signal), staleTime: 300_000 })
  return meta.data?.display_timezone ?? 'Asia/Jakarta'
}
