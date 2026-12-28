import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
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
  const formId = useId()
  const [initial] = useState(() => ({ uri: systems.length === 1 ? systems[0]!.uri : '', action: '' as Action | '' }))
  const [uri, setUri] = useState(initial.uri)
  const [action, setAction] = useState<Action | ''>(initial.action)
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
  const ready = !!job && !!result && systems.length > 0
  const decision = action === 'confirm_inventory' ? 'Keep the inventory serial number'
    : action === 'adopt_discovered' ? 'Use the BMC identity and mark the serial number verified' : null
  const preview = <EditorPreview state="Decision, not saved">
    <PreviewCard title={device.name} subtitle={<code>{endpoint.host}:{endpoint.port}</code>}
      status={<Status tone={!check ? 'unknown' : check.match === 'match' ? 'healthy' : 'warning'}>{check ? matchLabel[check.match] : 'No identity check'}</Status>}>
      <Facts label="Serial number comparison">
        <Fact label="Inventory serial number">{inventorySerial ?? NONE}</Fact>
        <Fact label="BMC serial number">{check?.discovered_serial ?? NONE}</Fact>
        <Fact label="BMC service tag">{check?.discovered_service_tag ?? NONE}</Fact>
      </Facts>
      <Facts label="Selected decision">
        <Fact label="System" wide>{uri ? <code>{uri}</code> : <span className="preview-empty">Not selected</span>}</Fact>
        <Fact label="Serial number" wide>{decision ?? <span className="preview-empty">Not selected</span>}</Fact>
      </Facts>
    </PreviewCard>
    <EditorNotice title="Monitoring can be enabled only after this review." />
  </EditorPreview>

  return <SplitEditor
    title={`Review BMC identity for ${endpoint.host}`}
    description={`${check ? matchLabel[check.match] : 'The test result has no identity check.'}. Monitoring can be enabled only after this review.`}
    formId={formId} busy={review.isPending} canSubmit={ready} dirty={changed(initial, { uri, action })} onClose={onClose}
    submitLabel="Save review"
    preview={ready ? preview : <EditorPreview><EditorNotice title="No test result to review yet." /></EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      {!ready
        ? <p className="empty">No test result to review yet. Run a connection test first.</p>
        : <>
          <EditorSection title="System">
            <fieldset className="choice-group">
              <legend>System matching {device.name}</legend>
              {systems.map(s => <label key={s.uri} className="choice">
                <input type="radio" name="bmc-system" value={s.uri} checked={uri === s.uri} onChange={() => setUri(s.uri)} />
                <span><code>{s.uri}</code><small className="block muted">Serial {s.serial ?? NONE} · service tag {s.service_tag ?? NONE} · {s.model ?? 'unknown model'}</small></span>
              </label>)}
            </fieldset>
          </EditorSection>
          <EditorSection title="Serial number">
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
          </EditorSection>
        </>}
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}
