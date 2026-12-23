import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PAGE_SIZE } from './bmc'
import { EndpointsPanel } from './EndpointsPanel'
import { useListParams, usePageTab } from '@/lib/listParams'
import { NetworksPanel } from './NetworksPanel'

function Count({ n }: { n?: number }) {
  return n === undefined ? null : <span className="tab-count">{n}</span>
}

/** Integrations → BMC Connections: every BMC endpoint, and the networks the collector may use. */
export function BmcConnectionsPage() {
  const [tab, show] = usePageTab('endpoints', 'networks')
  const { get, page } = useListParams()
  const filters = { q: get('q') || undefined, site_id: get('site') || undefined, connectivity: get('connectivity') || undefined, limit: String(PAGE_SIZE), page: String(page) }
  const endpoints = useQuery({
    queryKey: ['bmc-endpoints', filters],
    // The page travels with its rows, so row numbers never belong to another page.
    queryFn: async () => ({ ...await api.bmcEndpoints(filters), page }),
    placeholderData: keepPreviousData
  })
  const networks = useQuery({ queryKey: ['management-cidrs'], queryFn: () => api.managementCidrs() })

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
