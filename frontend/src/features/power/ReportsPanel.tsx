import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useListParams } from '@/lib/listParams'
import { CurrentReport } from './CurrentReport'
import { EnergyUsage } from './EnergyUsage'

/** Power & Energy → Reports: permanent records in ampere and in kWh (ADR-0022). */
export function ReportsPanel() {
  const { get, set } = useListParams()
  const report = get('report') === 'energy' ? 'energy' : 'current'
  return <Tabs value={report} onValueChange={v => set({ report: v === 'energy' ? v : '' })}>
    <TabsList className="tabs-touch report-choice" aria-label="Report">
      <TabsTrigger value="current">Current (A)</TabsTrigger><TabsTrigger value="energy">Energy (kWh)</TabsTrigger>
    </TabsList>
    <TabsContent value="current"><CurrentReport /></TabsContent>
    <TabsContent value="energy"><EnergyUsage /></TabsContent>
  </Tabs>
}
