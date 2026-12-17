import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { matchLabel, NONE } from './bmc'

type Action = 'confirm_inventory' | 'adopt_discovered'

/**
 * Operator decision for a test whose identity did not match on its own:
 * pick the system this device is, and whether inventory or the BMC holds
 * the right serial.
 */
export function ReviewDialog({ device, endpoint, onClose }: { device: Device; endpoint: BmcEndpoint; onClose: () => void }) {
  const client = useQueryClient()
  const job = endpoint.last_job
  const result = job?.result
  const systems = result?.discovery?.systems ?? []
  const check = result?.identity_check
  const [uri, setUri] = useState(systems.length === 1 ? systems[0]!.uri : '')
  const [action, setAction] = useState<Action | ''>('')
  const [error, setError] = useState('')
  const review = useMutation({
    mutationFn: () => api.reviewBmcEndpoint(endpoint.id, { job_id: job!.id, system_uri: uri, serial_action: action as Action }),
    onSuccess: () => {
      for (const k of [['device-bmc', device.id], ['device', device.id], ['bmc-endpoints']]) void client.invalidateQueries({ queryKey: k })
      onClose()
    },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!uri) { setError('Select the system that is this device.'); return }
    if (!action) { setError('Select which serial number is correct.'); return }
    setError('')
    review.mutate()
  }
  const inventorySerial = device.serial_number
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-wide">
      <DialogHeader>
        <DialogTitle>Review BMC identity for {endpoint.host}</DialogTitle>
        <DialogDescription>{check ? matchLabel[check.match] : 'The test result has no identity check.'}. Monitoring can be enabled only after this review.</DialogDescription>
      </DialogHeader>
      {!job || !result || systems.length === 0
        ? <p className="empty">No test result to review yet. Run a connection test first.</p>
        : <form className="auth-form" onSubmit={submit} noValidate>
          <dl className="facts" aria-label="Serial number comparison">
            <div><dt>Inventory serial number</dt><dd>{inventorySerial ?? NONE}</dd></div>
            <div><dt>BMC serial number</dt><dd>{check?.discovered_serial ?? NONE}</dd></div>
            <div><dt>BMC service tag</dt><dd>{check?.discovered_service_tag ?? NONE}</dd></div>
          </dl>
          <fieldset className="choice-group">
            <legend>System matching {device.name}</legend>
            {systems.map(s => <label key={s.uri} className="choice">
              <input type="radio" name="bmc-system" value={s.uri} checked={uri === s.uri} onChange={() => setUri(s.uri)} />
              <span><code>{s.uri}</code><small className="block muted">Serial {s.serial ?? NONE} · service tag {s.service_tag ?? NONE} · {s.model ?? 'unknown model'}</small></span>
            </label>)}
          </fieldset>
          <fieldset className="choice-group">
            <legend>Correct serial number</legend>
            <label className="choice">
              <input type="radio" name="bmc-serial" checked={action === 'confirm_inventory'} disabled={!inventorySerial} onChange={() => setAction('confirm_inventory')} />
              <span>Inventory is correct ({inventorySerial ?? 'not set'})<small className="block muted">Keep this BMC; the inventory serial number remains unchanged.</small></span>
            </label>
            <label className="choice">
              <input type="radio" name="bmc-serial" checked={action === 'adopt_discovered'} onChange={() => setAction('adopt_discovered')} />
              <span>Use BMC identity<small className="block muted">Replace the device serial number with the BMC service tag or serial number and mark it as verified.</small></span>
            </label>
          </fieldset>
          <FormError>{error}</FormError>
          <div className="form-actions">
            <Button type="submit" disabled={review.isPending}>{review.isPending ? 'Saving…' : 'Save review'}</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </form>}
    </DialogContent>
  </Dialog>
}
