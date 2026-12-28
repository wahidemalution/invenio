import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type Rack } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SelectField } from '@/components/form/Controls'
import { errorText } from '@/features/auth/messages'
import { categoryLabel } from './elevation'
import { MoveDialog } from './MoveDialog'
import { fetchAll, QueryState } from './shared'

/** Loads the device, then opens the shared place/move dialog. rackId preselects the target. */
export function MoveLoader({ deviceId, rackId, onClose }: { deviceId: string; rackId?: string; onClose: () => void }) {
  const device = useQuery({ queryKey: ['device', deviceId], queryFn: () => api.device(deviceId) })
  if (device.isError) return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent className="overlay">
    <DialogHeader><DialogTitle>Device could not be loaded</DialogTitle><DialogDescription>{errorText(device.error)}</DialogDescription></DialogHeader>
    <Button variant="outline" onClick={onClose}>Close</Button>
  </DialogContent></Dialog>
  if (!device.data) return null
  return <MoveDialog device={device.data} rackId={rackId} onClose={onClose} />
}

/** Picks a device of the site that is not in a rack yet; placing it uses the same dialog as the device page. */
export function PlaceDeviceDialog({ rack, onClose }: { rack: Pick<Rack, 'id' | 'site_id' | 'code'>; onClose: () => void }) {
  const [chosen, setChosen] = useState('')
  const [placing, setPlacing] = useState(false)
  const devices = useQuery({ queryKey: ['devices', 'unplaced', rack.site_id], queryFn: () => fetchAll(c => api.devices({ site_id: rack.site_id, unplaced: true }, c)),
    select: list => list.filter(d => d.type_height_u > 0) })
  if (placing) return <MoveLoader deviceId={chosen} rackId={rack.id} onClose={onClose} />
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Install device in rack {rack.code}</DialogTitle>
        <DialogDescription>Select a device at this site that is not installed in a rack. Choose rack units and check conflicts in the next step.</DialogDescription>
      </DialogHeader>
      <QueryState query={devices} what="devices" isEmpty={devices.data?.length === 0}
        emptyText="All devices at this site are already installed. Add a new device from the Devices page.">
        <form className="auth-form" onSubmit={e => { e.preventDefault(); if (chosen) setPlacing(true) }}>
          <SelectField label="Device" value={chosen} onChange={e => setChosen(e.target.value)} placeholder="Select device"
            options={(devices.data ?? []).map(d => ({ value: d.id, label: `${d.name} · ${categoryLabel[d.category] ?? d.category} ${d.type_height_u} U` }))} />
          <div className="form-actions">
            <Button type="submit" disabled={!chosen}>Continue</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </form>
      </QueryState>
    </DialogContent>
  </Dialog>
}
