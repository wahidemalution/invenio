import { Clock } from 'lucide-react'
import { Navigate, useSearchParams } from 'react-router'
import { Status } from '@/components/status/Status'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useListParams, usePageTab } from '@/lib/listParams'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { LivePanel } from './LivePanel'
import { useRackTable } from './RackCurrent'
import { ReportsPanel } from './ReportsPanel'
import { useLivePower } from './useLivePower'

/** Monitoring → Power & Energy: the load now, and the permanent usage records (ADR-0010, ADR-0020, ADR-0023). */
export function PowerEnergyPage() {
  const [tab, show] = usePageTab('live', 'energy')
  const racks = useRackTable()
  return <>
    <div className="page-header">
      <div><h1>Power &amp; Energy</h1><p><span>Electrical load of racks and servers now, and the daily record of ampere and kWh.</span></p></div>
      {tab === 'live' && <Updated />}
    </div>
    <Tabs value={tab} onValueChange={show}>
      <TabsList variant="line" className="tabs-line tabs-touch" aria-label="Power and energy sections">
        <TabsTrigger value="live">Live</TabsTrigger>
        <TabsTrigger value="energy">Reports</TabsTrigger>
      </TabsList>
      <TabsContent value="live"><LivePanel racks={racks} /></TabsContent>
      <TabsContent value="energy"><ReportsPanel /></TabsContent>
    </Tabs>
  </>
}

/** When the latest load was asked for. The API leaves out old readings but gives no time of the total. */
function Updated() {
  const tz = useDisplayTimezone()
  const q = useLivePower(useListParams().get('site'))
  if (!q.data) return null
  const at = formatTime(new Date(q.dataUpdatedAt).toISOString(), tz)
  return <div className="live-updated">{q.isError ? <Status tone="warning">Update failed. Values from {at}</Status>
    : <span title="Only readings that are still fresh are counted"><Clock aria-hidden="true" />Updated {at}</span>}</div>
}

/** /monitoring/energy was a page of its own; bookmarks keep working. */
export function OldEnergyAddress() {
  const [params] = useSearchParams()
  const next = new URLSearchParams(params)
  next.set('tab', 'energy')
  next.set('report', 'energy')
  return <Navigate to={`/monitoring/power?${next}`} replace />
}
