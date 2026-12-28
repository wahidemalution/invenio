import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'

/** Servers of one rack with their latest load. */
export function useRackServers(rack: { id: string | null; site_id: string } | undefined) {
  return useQuery({
    queryKey: ['power', 'rack-servers', rack?.id], refetchInterval: MONITOR_REFRESH_MS, enabled: !!rack,
    queryFn: () => api.monitoringPower({ site_id: rack?.site_id, rack_id: rack?.id ?? undefined })
  })
}

/** Latest load per rack of one site or of all sites. */
export function useLivePower(site: string) {
  return useQuery({ queryKey: ['power', 'overview', site], queryFn: () => api.monitoringPower({ site_id: site || undefined }), refetchInterval: MONITOR_REFRESH_MS })
}
