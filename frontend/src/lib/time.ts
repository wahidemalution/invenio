import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'

/** Formats a UTC instant in the configured display zone; invalid or missing is "—". */
export function formatTime(iso: string | null | undefined, timeZone = 'Asia/Jakarta') {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short'
  }).format(date)
}

/** Display timezone from /api/v1/meta, falling back to the documented default. */
export function useDisplayTimezone() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: ({ signal }) => api.meta(signal), staleTime: 300_000 })
  return meta.data?.display_timezone ?? 'Asia/Jakarta'
}
