import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { usePermission } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { connectivityView, isJobActive, jobErrorText, jobPollInterval, jobStatusLabel, matchLabel, NONE, shortPin, statusView } from './bmc'
import { EnrolDialog, type EnrolMode } from './EnrolDialog'
import { ReviewDialog } from './ReviewDialog'

const capabilityLabel: Record<string, string> = {
  host: 'Host', cpu: 'CPU', memory: 'Memory', storage: 'Storage', network: 'Network', psu: 'Power supply', thermal: 'Thermal', logs: 'Log', firmware: 'Firmware', actions: 'Actions'
}
const capabilityValue: Record<string, string> = { supported: 'Supported', unsupported: 'Unsupported', unknown: 'Unknown', permission_denied: 'Permission denied' }

function ArchiveBmcDialog({ deviceId, id, rowVersion, host, onClose }: { deviceId: string; id: string; rowVersion: number; host: string; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const remove = useMutation({
    mutationFn: () => api.archiveBmcEndpoint(id, rowVersion),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['device-bmc', deviceId] }); void client.invalidateQueries({ queryKey: ['bmc-endpoints'] }); void client.invalidateQueries({ queryKey: ['credentials'] }); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Remove BMC {host}</DialogTitle>
        <DialogDescription>The endpoint will be archived, pending tests cancelled, and its password erased from the vault. The credential cannot be used again. Audit history is retained.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={remove.isPending} onClick={() => { setError(''); remove.mutate() }}>{remove.isPending ? 'Removing…' : 'Remove BMC'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>
}

/** Device detail tab: the device's BMC, its last test, review and monitoring. */
export function BmcTab({ device }: { device: Device }) {
  const client = useQueryClient()
  const perm = usePermission()
  const tz = useDisplayTimezone()
  const manage = perm.can('credentials.manage', device.site_id) && !device.archived_at
  const [dialog, setDialog] = useState<EnrolMode | 'review' | 'archive' | null>(null)
  const [error, setError] = useState('')
  const q = useQuery({
    queryKey: ['device-bmc', device.id],
    queryFn: () => api.deviceBmc(device.id),
    refetchInterval: query => jobPollInterval(query.state.data?.last_job?.status)
  })
  const refresh = () => { void client.invalidateQueries({ queryKey: ['device-bmc', device.id] }); void client.invalidateQueries({ queryKey: ['bmc-endpoints'] }) }
  const test = useMutation({ mutationFn: (id: string) => api.testBmcEndpoint(id), onSuccess: refresh, onError: err => setError(errorText(err)) })
  // Shown at once while the request runs; the server value wins when it returns.
  const [monitorPending, setMonitorPending] = useState<boolean | null>(null)
  const monitor = useMutation({
    mutationFn: (v: { id: string; row_version: number; enabled: boolean }) => api.setBmcMonitoring(v.id, { row_version: v.row_version, enabled: v.enabled }),
    onMutate: v => setMonitorPending(v.enabled),
    onSuccess: data => { client.setQueryData(['device-bmc', device.id], data); refresh() },
    onError: err => setError(errorText(err)),
    onSettled: () => setMonitorPending(null)
  })

  if (q.isPending) return <p className="empty" role="status">Loading BMC…</p>
  if (q.isError) return <div className="empty" role="alert">{errorText(q.error)} <Button variant="link" onClick={() => void q.refetch()}>Try again</Button></div>
  const e = q.data
  if (!e) return <Section title="BMC">
    <div className="section-body">
      <p className="empty">No BMC for this device yet. Register its IP address, TLS trust and unique credentials so the collector can verify its identity.</p>
      {manage && <div className="form-actions panel-actions"><Button onClick={() => setDialog('create')}>Register BMC</Button></div>}
    </div>
    {dialog === 'create' && <EnrolDialog device={device} mode="create" onClose={() => setDialog(null)} />}
  </Section>

  const st = statusView(e)
  const conn = connectivityView(e.connectivity)
  const job = e.last_job
  const failure = jobErrorText(job?.result)
  const check = job?.result?.identity_check
  const active = isJobActive(job)
  const monitoring = monitorPending ?? e.monitoring_enabled
  return <>
    <div className="device-grid">
      <div className="device-stack">
        <Section title="Connection" detail={active ? 'Test in progress; this page updates automatically.' : undefined}>
          <div className="section-body">
            <Facts label="BMC details">
              <Fact label="Status"><Status tone={st.tone}>{st.label}</Status></Fact>
              <Fact label="Connectivity">{e.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</Fact>
              <Fact label="Address"><code>{e.host}:{e.port}</code></Fact>
              <Fact label="TLS trust">{e.tls.mode === 'pin' ? <>Fingerprint <code>{shortPin(e.tls.pin_sha256)}</code></> : <>CA <code>{shortPin(e.tls.ca_sha256)}</code>{e.tls.server_name && <> · name {e.tls.server_name}</>}</>}</Fact>
              <Fact label="Last connection test" wide>{job ? <>{jobStatusLabel[job.status]}{job.finished_at && <> · {formatTime(job.finished_at, tz)}</>}{job.result && <> · {job.result.elapsed_ms == null ? NONE : `${job.result.elapsed_ms} ms`}</>}</> : NONE}</Fact>
            </Facts>
            {failure && <p className="form-error fact-divider" role="alert">{failure}</p>}
            {manage && <div className="form-actions fact-divider">
              <Button variant={e.status === 'failed' ? 'default' : 'outline'} disabled={active || test.isPending} onClick={() => { setError(''); test.mutate(e.id) }}>{active ? 'Testing…' : 'Test connection'}</Button>
              <Button variant="outline" onClick={() => setDialog('edit')}>Edit address or TLS</Button>
            </div>}
            <FormError>{error}</FormError>
          </div>
        </Section>
        <Section title="Credentials and identity">
          <div className="section-body">
            <Facts label="BMC credentials and identity">
              <Fact label="Credentials">{perm.can('credentials.manage', device.site_id) ? <Link className="device-link" to={`/settings/vault/${e.credential.id}`}>{e.credential.label}</Link> : e.credential.label}<small className="block muted">{e.credential.username} · version {e.credential.version}</small>{e.credential.last_validated_at && <small className="block muted">Last tested {formatTime(e.credential.last_validated_at, tz)}</small>}</Fact>
              <Fact label="Identity check">{check ? matchLabel[check.match] : NONE}</Fact>
              <Fact label="Serial number from BMC"><span className="mono">{e.identity?.serial ?? NONE}</span></Fact>
              <Fact label="Service tag"><span className="mono">{e.identity?.service_tag ?? NONE}</span></Fact>
              <Fact label="Selected system" wide>{e.system_uri ? <code>{e.system_uri}</code> : NONE}</Fact>
            </Facts>
            {manage && <div className="form-actions fact-divider">
              {e.status === 'needs_review' && !active && <Button onClick={() => setDialog('review')}>Review identity</Button>}
              <Button variant="outline" onClick={() => setDialog('credential')}>Rotate credentials</Button>
            </div>}
          </div>
        </Section>
      </div>
      <div className="device-stack">
        <Section title="Monitoring" aside={<Status tone={monitoring ? 'healthy' : 'unknown'}>{monitoring ? 'Running' : 'Stopped'}</Status>}>
          <div className="section-body monitor-panel">
            <p className="field-hint" id={`bmc-monitor-hint-${e.id}`}>{e.status !== 'ready' ? 'Monitoring can start after a successful test and verified identity (Ready status).'
              : monitoring ? 'The collector reads this device\'s health regularly.' : `This device is not being read yet.${manage ? ' Click Start monitoring to start collecting data.' : ''}`}</p>
            {manage && <Button variant={monitoring || e.status !== 'ready' ? 'outline' : 'default'} disabled={e.status !== 'ready' || monitor.isPending} aria-describedby={`bmc-monitor-hint-${e.id}`}
              onClick={() => { setError(''); monitor.mutate({ id: e.id, row_version: e.row_version, enabled: !monitoring }) }}>{monitoring ? 'Stop monitoring' : 'Start monitoring'}</Button>}
          </div>
        </Section>
        {e.capabilities && <Section title="Redfish capabilities" detail="Found in the last connection test. Data already read is kept.">
          <dl className="capability-grid section-body" aria-label="Redfish capabilities">
            {Object.entries(capabilityLabel).map(([k, label]) => <div key={k}><dt>{label}</dt><dd className={e.capabilities?.[k] === 'supported' ? undefined : 'muted'}>{capabilityValue[e.capabilities?.[k] ?? ''] ?? NONE}</dd></div>)}
          </dl>
        </Section>}
        {manage && <Section title="Remove BMC configuration">
          <div className="section-body monitor-panel">
            <p className="field-hint">The endpoint will be archived and its password erased from the vault. Audit history is retained.</p>
            <Button variant="outline" className="danger-text" onClick={() => setDialog('archive')}>Remove BMC</Button>
          </div>
        </Section>}
      </div>
    </div>
    {(dialog === 'edit' || dialog === 'credential') && <EnrolDialog device={device} endpoint={e} mode={dialog} onClose={() => setDialog(null)} />}
    {dialog === 'review' && <ReviewDialog device={device} endpoint={e} onClose={() => setDialog(null)} />}
    {dialog === 'archive' && <ArchiveBmcDialog deviceId={device.id} id={e.id} rowVersion={e.row_version} host={e.host} onClose={() => setDialog(null)} />}
  </>
}
