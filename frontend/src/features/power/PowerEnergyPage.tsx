import { Navigate, useSearchParams } from 'react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { usePageTab } from '@/lib/listParams'
import { EnergyUsage } from './EnergyUsage'
import { LivePanel } from './LivePanel'

/** Monitoring → Power & Energy: the load now, and the permanent usage records (ADR-0010, ADR-0020). */
export function PowerEnergyPage() {
  const [tab, show] = usePageTab('live', 'energy')
  return <>
    <div className="page-header">
      <div><h1>Power &amp; Energy</h1><p><span>Live shows the current of each rack and server, with power and temperature. Energy report shows the kWh they used.</span></p></div>
    </div>
    <Tabs value={tab} onValueChange={show}>
      <TabsList variant="line" className="tabs-line tabs-touch" aria-label="Power and energy sections">
        <TabsTrigger value="live">Live</TabsTrigger>
        <TabsTrigger value="energy">Energy report</TabsTrigger>
      </TabsList>
      <TabsContent value="live"><LivePanel /></TabsContent>
      <TabsContent value="energy">
        <p className="panel-hint">Server energy usage records by rack, site, or server. Daily records are retained permanently.</p>
        <EnergyUsage />
      </TabsContent>
    </Tabs>
  </>
}

/** /monitoring/energy was a page of its own; bookmarks keep working. */
export function OldEnergyAddress() {
  const [params] = useSearchParams()
  const next = new URLSearchParams(params)
  next.set('tab', 'energy')
  return <Navigate to={`/monitoring/power?${next}`} replace />
}
