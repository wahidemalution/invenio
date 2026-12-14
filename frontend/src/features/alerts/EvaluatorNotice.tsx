import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { formatTime, useDisplayTimezone } from '@/lib/time'

/** Says when the worker stopped evaluating, so an old or empty list is not read as "all clear". */
export function EvaluatorNotice() {
  const zone = useDisplayTimezone()
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api.overview(), refetchInterval: MONITOR_REFRESH_MS })
  const a = overview.data?.alerts
  if (!a?.evaluation_late) return null
  return <p className="page-notice" role="alert">
    {a.evaluated_at ? `Evaluasi alert berhenti sejak ${formatTime(a.evaluated_at, zone)}.` : 'Evaluasi alert belum pernah berjalan.'} Daftar alert bisa tidak lengkap. Periksa layanan worker.
  </p>
}
