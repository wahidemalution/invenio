import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Box, Ellipsis, RefreshCw } from 'lucide-react'
import { api, ApiError, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CheckField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { categoryIcon } from './categoryIcon'
import { categoryLabel, unitRange } from './elevation'
import { InterfacesTab } from './InterfacesTab'
import { BmcTab } from '@/features/bmc/BmcTab'
import { DeviceStatusStrip } from '@/features/monitoring/DeviceStatusStrip'
import { HealthTab } from '@/features/monitoring/HealthTab'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { DeviceDialog } from './DeviceDialog'
import { DeviceOverview, PlacementFacts } from './DeviceOverview'
import { historyRow, HistoryTable } from './HistoryTable'
import { MoveDialog, ReleaseDialog } from './MoveDialog'
import { LifecycleStatus, orNone, usePermission } from './shared'

/** The typed confirmation must equal the device name exactly. */
export const archiveConfirmed = (typed: string, name: string) => typed.trim() === name

function ArchiveDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const client = useQueryClient()
  const [typed, setTyped] = useState('')
  const [reason, setReason] = useState('')
  const [release, setRelease] = useState(false)
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState<'cables' | 'addresses' | 'bmc' | null>(null)
  const archive = useMutation({
    mutationFn: () => api.archiveDevice(device.id, { row_version: device.row_version, reason: reason.trim(), confirm_release_placement: release }),
    onSuccess: () => { for (const k of ['device', 'devices', 'elevation', 'racks', 'rack']) void client.invalidateQueries({ queryKey: [k] }); onClose() },
    onError: err => {
      setBlocked(err instanceof ApiError && err.code === 'device_has_cables' ? 'cables' : err instanceof ApiError && err.code === 'device_has_addresses' ? 'addresses' : err instanceof ApiError && err.code === 'device_has_bmc' ? 'bmc' : null)
      setError(errorText(err))
    }
  })
  const placed = device.placement !== null
  const ready = archiveConfirmed(typed, device.name) && reason.trim() !== '' && (!placed || release)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Arsipkan {device.name}</DialogTitle>
        <DialogDescription>Perangkat ditandai dinonaktifkan dan disembunyikan dari daftar. Riwayatnya tetap tersimpan.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" noValidate onSubmit={e => { e.preventDefault(); setError(''); if (ready) archive.mutate() }}>
        <TextAreaField label="Alasan pengarsipan" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} />
        {placed && <CheckField label="Lepaskan penempatan di rack saat mengarsipkan" checked={release} onChange={e => setRelease(e.target.checked)}
          hint={`Perangkat sekarang di rack ${device.placement?.rack_code}, ${unitRange(device.placement?.start_u ?? 0, device.placement?.height_u ?? 0)}. Unit itu akan dikosongkan.`} />}
        <Field label={`Ketik "${device.name}" untuk mengonfirmasi`} value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        <FormError>{error}</FormError>
        {blocked === 'cables' && <p><Link className="device-link" to={`/infrastructure/connections?device_id=${device.id}`}>Lihat kabel perangkat ini di halaman Koneksi</Link></p>}
        {blocked === 'bmc' && <p>Hapus BMC perangkat ini dulu dari tab BMC.</p>}
        {blocked === 'addresses' && <p><Link className="device-link" to={`/ipam/addresses?device_id=${device.id}`}>Lihat alamat IP perangkat ini dan lepaskan dulu</Link></p>}
        <div className="form-actions">
          <Button type="submit" variant="destructive" disabled={!ready || archive.isPending}>{archive.isPending ? 'Mengarsipkan…' : 'Arsipkan perangkat'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

type DialogName = 'edit' | 'archive' | 'move' | 'release'

function LocationTab({ device: d, writable, onDialog }: { device: Device; writable: boolean; onDialog: (name: DialogName) => void }) {
  const tz = useDisplayTimezone()
  const history = useInfiniteQuery({
    queryKey: ['device-history', d.id],
    queryFn: ({ pageParam }) => api.deviceHistory(d.id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const latest = history.data?.pages[0]?.items[0]
  const move = latest && historyRow(latest)
  const rackable = d.type_height_u > 0
  return <div className="device-stack">
    <div className="device-grid">
      <Section title="Lokasi sekarang">
        <div className="section-body">
          <PlacementFacts device={d} />
          {(d.placement || (writable && rackable)) && <div className="form-actions fact-divider">
            {writable && rackable && <Button onClick={() => onDialog('move')}>{d.placement ? 'Pindahkan perangkat' : 'Pasang di rack'}</Button>}
            {writable && d.placement && <Button variant="outline" onClick={() => onDialog('release')}>Lepaskan dari rack</Button>}
            {d.placement && <Button variant="outline" asChild><Link to={`/infrastructure/racks/${d.placement.rack_id}`}>Buka rack</Link></Button>}
          </div>}
        </div>
      </Section>
      {latest && move && <Section title="Aktivitas terakhir">
        <div className="section-body"><Facts label="Aktivitas penempatan terakhir">
          <Fact label="Aksi">{move.kind}</Fact>
          <Fact label="Waktu">{formatTime(latest.occurred_at, tz)}</Fact>
          <Fact label="Dari">{move.from}</Fact>
          <Fact label="Ke">{move.to}</Fact>
          <Fact label="Oleh">{orNone(latest.actor_username)}</Fact>
        </Facts></div>
      </Section>}
    </div>
    <Section title="Riwayat penempatan" detail="Terbaru dulu.">
      <HistoryTable query={history} label="Riwayat penempatan perangkat" showDevice={false} />
    </Section>
  </div>
}

const tabs = { summary: 'Ringkasan', location: 'Lokasi & riwayat', interfaces: 'Antarmuka', health: 'Kesehatan', bmc: 'BMC' }

export function DeviceDetailPage() {
  const { deviceId = '' } = useParams()
  const client = useQueryClient()
  const perm = usePermission()
  const [params, setParams] = useSearchParams()
  const tab = Object.hasOwn(tabs, params.get('tab') ?? '') ? params.get('tab')! : 'summary'
  const tabList = useRef<HTMLDivElement>(null)
  const [dialog, setDialog] = useState<DialogName | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const device = useQuery({ queryKey: ['device', deviceId], queryFn: () => api.device(deviceId) })
  const monitored = !!device.data && perm.can('monitoring.read', device.data.site_id)
  // Read once for the strip and every tab.
  const mon = useQuery({ queryKey: ['device-monitoring', deviceId], queryFn: () => api.deviceMonitoring(deviceId), refetchInterval: MONITOR_REFRESH_MS, enabled: monitored })
  const comps = useQuery({ queryKey: ['device-components', deviceId], queryFn: () => api.deviceComponents(deviceId), refetchInterval: MONITOR_REFRESH_MS, enabled: monitored && !!mon.data?.endpoint_id })
  const sync = useMutation({
    mutationFn: () => api.syncDeviceMonitoring(deviceId),
    onSuccess: () => { setNotice('Permintaan terkirim. Collector membaca ulang perangkat ini dalam beberapa detik.'); void client.invalidateQueries({ queryKey: ['device-monitoring', deviceId] }) },
    onError: err => setError(errorText(err))
  })
  // On a phone the tabs scroll sideways; keep the open one in sight.
  useEffect(() => {
    const list = tabList.current
    const active = list?.querySelector<HTMLElement>('[data-state="active"]')
    if (list && active) list.scrollLeft = active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2
  }, [tab, device.isSuccess])
  if (device.isPending) return <p className="empty" role="status">Memuat perangkat…</p>
  if (device.isError) return <div className="empty" role="alert">{errorText(device.error)} <Link to="/infrastructure/devices">Kembali ke daftar perangkat</Link></div>
  const d = device.data
  const writable = perm.can('inventory.write', d.site_id) && !d.archived_at
  const canSync = !!mon.data?.endpoint_id && mon.data.monitoring_enabled && perm.can('monitoring.sync', d.site_id)
  const Icon = categoryIcon[d.category] ?? Box
  const place = d.placement ? `${d.site_code} / ${d.placement.room_code} / ${d.placement.rack_code} / ${unitRange(d.placement.start_u, d.placement.height_u)}` : `${d.site_code}, tidak di rack`

  return <div className="device-page">
    <div className="page-header">
      <div className="device-heading">
        <span className="device-icon" aria-hidden="true"><Icon /></span>
        <div>
          <h1>{d.name}</h1>
          <p>{d.archived_at ? <Status tone="unknown">Diarsipkan</Status> : <LifecycleStatus value={d.lifecycle} />}<span>{d.manufacturer_name} {d.type_model} · {categoryLabel[d.category] ?? d.category} · {place}</span></p>
        </div>
      </div>
      {(writable || canSync) && <div className="form-actions">
        {writable && <Button variant="outline" onClick={() => setDialog('edit')}>Ubah perangkat</Button>}
        {canSync && <Button disabled={sync.isPending} onClick={() => { setError(''); setNotice(''); sync.mutate() }}><RefreshCw />{sync.isPending ? 'Mengirim permintaan…' : 'Sinkronkan sekarang'}</Button>}
        {writable && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="Tindakan lain" title="Tindakan lain"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => setDialog('archive')}><Archive />Arsipkan perangkat</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>}
      </div>}
    </div>
    {notice && <p className="rack-notice device-message" role="status">{notice}</p>}
    {error && <div className="device-message"><FormError>{error}</FormError></div>}
    <DeviceStatusStrip query={mon} components={comps.data} allowed={monitored} />
    <Tabs value={tab} onValueChange={v => setParams(v === 'summary' ? {} : { tab: v }, { replace: true })}>
      <TabsList ref={tabList} variant="line" className="tabs-line" aria-label="Bagian perangkat">
        {Object.entries(tabs).map(([value, label]) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="summary"><DeviceOverview device={d} mon={mon} monitored={monitored} /></TabsContent>
      <TabsContent value="location"><LocationTab device={d} writable={writable} onDialog={setDialog} /></TabsContent>
      <TabsContent value="interfaces"><InterfacesTab device={d} writable={writable} /></TabsContent>
      <TabsContent value="health">{monitored ? <HealthTab device={d} mon={mon} comps={comps} /> : <p className="empty">Anda tidak punya izin melihat pemantauan di site ini.</p>}</TabsContent>
      <TabsContent value="bmc"><BmcTab device={d} /></TabsContent>
    </Tabs>
    {dialog === 'edit' && <DeviceDialog device={d} onClose={() => setDialog(null)} />}
    {dialog === 'archive' && <ArchiveDialog device={d} onClose={() => setDialog(null)} />}
    {dialog === 'move' && <MoveDialog device={d} onClose={() => setDialog(null)} />}
    {dialog === 'release' && <ReleaseDialog device={d} onClose={() => setDialog(null)} />}
  </div>
}
