import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PAGE_SIZE } from './bmc'
import { EndpointsPanel } from './EndpointsPanel'
import { useListParams } from '@/lib/listParams'
import { NetworksPanel } from './NetworksPanel'

function Count({ n }: { n?: number }) {
  return n === undefined ? null : <span className="tab-count">{n}</span>
}

/** Integrations → BMC Connections: every BMC endpoint, and the networks the collector may use. */
export function BmcConnectionsPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'networks' ? 'networks' : 'endpoints'
  const { get, page } = useListParams()
  const filters = { q: get('q') || undefined, site_id: get('site') || undefined, connectivity: get('connectivity') || undefined, limit: String(PAGE_SIZE), page: String(page) }
  const endpoints = useQuery({
    queryKey: ['bmc-endpoints', filters],
    // The page travels with its rows, so row numbers never belong to another page.
    queryFn: async () => ({ ...await api.bmcEndpoints(filters), page }),
    placeholderData: keepPreviousData
  })
  const networks = useQuery({ queryKey: ['management-cidrs'], queryFn: () => api.managementCidrs() })
  // One click reports the tab twice (press, then focus); only the first may add a step to the history.
  const shown = useRef(tab)
  useEffect(() => { shown.current = tab }, [tab])
  const show = (v: string) => {
    if (v === shown.current) return
    shown.current = v === 'networks' ? 'networks' : 'endpoints'
    setParams(prev => {
      const next = new URLSearchParams(prev)
      if (v === 'networks') next.set('tab', v); else next.delete('tab')
      return next
    })
  }

  return <>
    <div className="page-header">
      <div><h1>BMC Connections</h1><p><span>Registered BMC endpoints and allowed management networks. BMC passwords are never shown.</span></p></div>
    </div>
    <Tabs value={tab} onValueChange={show}>
      <TabsList variant="line" className="tabs-line tabs-touch" aria-label="BMC Connections sections">
        <TabsTrigger value="endpoints">Endpoints <Count n={endpoints.data?.registered} /></TabsTrigger>
        <TabsTrigger value="networks">Management Networks <Count n={networks.data?.items.length} /></TabsTrigger>
      </TabsList>
      <TabsContent value="endpoints"><EndpointsPanel query={endpoints} /></TabsContent>
      <TabsContent value="networks"><NetworksPanel query={networks} /></TabsContent>
    </Tabs>
  </>
}
