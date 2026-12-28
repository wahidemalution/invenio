import { useState } from 'react'
import { Link } from 'react-router'
import type { HardwareEvent } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { formatTime } from '@/lib/time'
import { healthView, NONE } from './monitoring'

/** One recorded event, read-only, at the right edge of the screen. */
export function EventSheet({ event: e, siteCode, tz, onClose }: { event: HardwareEvent; siteCode: string; tz: string; onClose: () => void }) {
  const [copied, setCopied] = useState('')
  const s = healthView(e.severity)
  const occurred = formatTime(e.occurred_at, tz), received = formatTime(e.received_at, tz)
  async function copy() {
    const text = [`${s.label}: ${e.message}`, `Code: ${e.message_id ?? NONE}`, `Device: ${e.device_name}`, `Site: ${siteCode}`, `Event time: ${occurred}`, `Received: ${received}`].join('\n')
    try { await navigator.clipboard.writeText(text); setCopied('Copied.') } catch { setCopied('The browser refused the clipboard. Select the text to copy it.') }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-sheet">
      <DialogHeader><DialogTitle>Event details</DialogTitle>
        <DialogDescription>As recorded by the BMC. An old event does not mean the fault is still there.</DialogDescription></DialogHeader>
      <div className="event-summary">
        <Status tone={s.tone}>{s.label}</Status>
        <p>{e.message}</p>
        {e.message_id && <code>{e.message_id}</code>}
      </div>
      <Facts label="Event fields">
        <Fact label="Device">{e.device_name}</Fact>
        <Fact label="Site">{siteCode}</Fact>
        <Fact label="Event time">{occurred}</Fact>
        <Fact label="Received">{received}</Fact>
        <Fact label="Log entry"><code>{e.entry_id}</code></Fact>
        <Fact label="Severity from BMC">{e.severity_raw ?? NONE}</Fact>
      </Facts>
      <div className="form-actions">
        <Button asChild variant="outline"><Link to={`/infrastructure/devices/${e.device_id}`}>Open device</Link></Button>
        <Button variant="outline" onClick={() => void copy()}>Copy event details</Button>
        <span className="field-hint" role="status">{copied}</span>
      </div>
    </DialogContent>
  </Dialog>
}
