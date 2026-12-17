import { useQuery } from '@tanstack/react-query'
import { api, type Rack } from '@/api/client'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'

/** Live power of one rack and its servers, from the same readings as the Power & Thermal page. */
export function useRackPower(rack: Pick<Rack, 'id' | 'site_id'>, enabled: boolean) {
  return useQuery({
    queryKey: ['power', 'rack', rack.id], enabled, refetchInterval: MONITOR_REFRESH_MS,
    queryFn: () => api.monitoringPower({ site_id: rack.site_id, rack_id: rack.id }),
    select: p => ({ group: p.racks.find(r => r.id === rack.id) ?? null, devices: p.devices ?? [] })
  })
}
