import { useState } from 'react'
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
  host: 'Host', cpu: 'CPU', memory: 'Memori', storage: 'Storage', network: 'Jaringan', psu: 'Catu daya', thermal: 'Termal', logs: 'Log', firmware: 'Firmware', actions: 'Aksi'
}
const capabilityValue: Record<string, string> = { supported: 'Didukung', unsupported: 'Tidak didukung', unknown: 'Tidak diketahui', permission_denied: 'Tanpa izin' }

function ArchiveBmcDialog({ deviceId, id, rowVersion, host, onClose }: { deviceId: string; id: string; rowVersion: number; host: string; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const remove = useMutation({
    mutationFn: () => api.archiveBmcEndpoint(id, rowVersion),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['device-bmc', deviceId] }); void client.invalidateQueries({ queryKey: ['bmc-endpoints'] }); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Hapus BMC {host}</DialogTitle>
        <DialogDescription>Endpoint diarsipkan, uji yang tertunda dibatalkan, dan kredensialnya dicabut. Riwayat audit tetap tersimpan.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={remove.isPending} onClick={() => { setError(''); remove.mutate() }}>{remove.isPending ? 'Menghapus…' : 'Hapus BMC'}</Button>
        <Button variant="ghost" onClick={onClose}>Batal</Button>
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

  if (q.isPending) return <p className="empty" role="status">Memuat BMC…</p>
  if (q.isError) return <div className="empty" role="alert">{errorText(q.error)} <Button variant="link" onClick={() => void q.refetch()}>Coba lagi</Button></div>
  const e = q.data
  if (!e) return <Section title="BMC">
    <div className="section-body">
      <p className="empty">Belum ada BMC untuk perangkat ini. Daftarkan alamat IP, kepercayaan TLS, dan kredensial uniknya agar collector bisa memverifikasi identitas.</p>
      {manage && <div className="form-actions panel-actions"><Button onClick={() => setDialog('create')}>Daftarkan BMC</Button></div>}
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
        <Section title="Koneksi" detail={active ? 'Uji sedang berjalan; halaman diperbarui otomatis.' : undefined}>
          <div className="section-body">
            <Facts label="Data BMC">
              <Fact label="Status"><Status tone={st.tone}>{st.label}</Status></Fact>
              <Fact label="Konektivitas">{e.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</Fact>
              <Fact label="Alamat"><code>{e.host}:{e.port}</code></Fact>
              <Fact label="Kepercayaan TLS">{e.tls.mode === 'pin' ? <>Sidik jari <code>{shortPin(e.tls.pin_sha256)}</code></> : <>CA <code>{shortPin(e.tls.ca_sha256)}</code>{e.tls.server_name && <> · nama {e.tls.server_name}</>}</>}</Fact>
              <Fact label="Uji terakhir" wide>{job ? <>{jobStatusLabel[job.status]}{job.finished_at && <> · {formatTime(job.finished_at, tz)}</>}{job.result && <> · {job.result.elapsed_ms == null ? NONE : `${job.result.elapsed_ms} ms`}</>}</> : NONE}</Fact>
            </Facts>
            {failure && <p className="form-error fact-divider" role="alert">{failure}</p>}
            {manage && <div className="form-actions fact-divider">
              <Button variant={e.status === 'failed' ? 'default' : 'outline'} disabled={active || test.isPending} onClick={() => { setError(''); test.mutate(e.id) }}>{active ? 'Sedang diuji…' : 'Uji koneksi'}</Button>
              <Button variant="outline" onClick={() => setDialog('edit')}>Ubah alamat atau TLS</Button>
            </div>}
            <FormError>{error}</FormError>
          </div>
        </Section>
        <Section title="Kredensial dan identitas">
          <div className="section-body">
            <Facts label="Kredensial dan identitas BMC">
              <Fact label="Kredensial">{e.credential.username} · versi {e.credential.version}{e.credential.last_validated_at && <small className="block muted">Terakhir diuji {formatTime(e.credential.last_validated_at, tz)}</small>}</Fact>
              <Fact label="Pemeriksaan identitas">{check ? matchLabel[check.match] : NONE}</Fact>
              <Fact label="Nomor seri dari BMC"><span className="mono">{e.identity?.serial ?? NONE}</span></Fact>
              <Fact label="Service tag"><span className="mono">{e.identity?.service_tag ?? NONE}</span></Fact>
              <Fact label="Sistem terpilih" wide>{e.system_uri ? <code>{e.system_uri}</code> : NONE}</Fact>
            </Facts>
            {manage && <div className="form-actions fact-divider">
              {e.status === 'needs_review' && !active && <Button onClick={() => setDialog('review')}>Tinjau identitas</Button>}
              <Button variant="outline" onClick={() => setDialog('credential')}>Ganti kredensial</Button>
            </div>}
          </div>
        </Section>
      </div>
      <div className="device-stack">
        <Section title="Pemantauan" aside={<Status tone={monitoring ? 'healthy' : 'unknown'}>{monitoring ? 'Berjalan' : 'Mati'}</Status>}>
          <div className="section-body monitor-panel">
            <p className="field-hint" id={`bmc-monitor-hint-${e.id}`}>{e.status !== 'ready' ? 'Pemantauan bisa dimulai setelah uji berhasil dan identitas terverifikasi (status Siap).'
              : monitoring ? 'Collector membaca kesehatan perangkat ini secara berkala.' : `Perangkat ini belum dibaca.${manage ? ' Klik Mulai pemantauan untuk mulai mengambil data.' : ''}`}</p>
            {manage && <Button variant={monitoring || e.status !== 'ready' ? 'outline' : 'default'} disabled={e.status !== 'ready' || monitor.isPending} aria-describedby={`bmc-monitor-hint-${e.id}`}
              onClick={() => { setError(''); monitor.mutate({ id: e.id, row_version: e.row_version, enabled: !monitoring }) }}>{monitoring ? 'Hentikan pemantauan' : 'Mulai pemantauan'}</Button>}
          </div>
        </Section>
        {e.capabilities && <Section title="Kemampuan Redfish" detail="Ditemukan pada uji koneksi terakhir. Data yang sudah terbaca tetap tersimpan.">
          <dl className="capability-grid section-body" aria-label="Kemampuan Redfish">
            {Object.entries(capabilityLabel).map(([k, label]) => <div key={k}><dt>{label}</dt><dd className={e.capabilities?.[k] === 'supported' ? undefined : 'muted'}>{capabilityValue[e.capabilities?.[k] ?? ''] ?? NONE}</dd></div>)}
          </dl>
        </Section>}
        {manage && <Section title="Hapus konfigurasi BMC">
          <div className="section-body monitor-panel">
            <p className="field-hint">Endpoint diarsipkan dan kredensialnya dicabut. Riwayat audit tetap tersimpan.</p>
            <Button variant="outline" className="danger-text" onClick={() => setDialog('archive')}>Hapus BMC</Button>
          </div>
        </Section>}
      </div>
    </div>
    {(dialog === 'edit' || dialog === 'credential') && <EnrolDialog device={device} endpoint={e} mode={dialog} onClose={() => setDialog(null)} />}
    {dialog === 'review' && <ReviewDialog device={device} endpoint={e} onClose={() => setDialog(null)} />}
    {dialog === 'archive' && <ArchiveBmcDialog deviceId={device.id} id={e.id} rowVersion={e.row_version} host={e.host} onClose={() => setDialog(null)} />}
  </>
}
