import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CheckField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { categoryLabel, faceLabel, unitRange } from './elevation'
import { InterfacesTab } from './InterfacesTab'
import { BmcTab } from '@/features/bmc/BmcTab'
import { HealthTab } from '@/features/monitoring/HealthTab'
import { DeviceDialog } from './DeviceDialog'
import { HistoryTable } from './HistoryTable'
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

export function DeviceDetailPage() {
  const { deviceId = '' } = useParams()
  const perm = usePermission()
  const tz = useDisplayTimezone()
  const [tab, setTab] = useState('summary')
  const [dialog, setDialog] = useState<'edit' | 'archive' | 'move' | 'release' | null>(null)
  const device = useQuery({ queryKey: ['device', deviceId], queryFn: () => api.device(deviceId) })
  const history = useInfiniteQuery({
    queryKey: ['device-history', deviceId],
    queryFn: ({ pageParam }) => api.deviceHistory(deviceId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    enabled: tab === 'location'
  })
  if (device.isPending) return <p className="empty" role="status">Memuat perangkat…</p>
  if (device.isError) return <div className="empty" role="alert">{errorText(device.error)} <Link to="/infrastructure/devices">Kembali ke daftar perangkat</Link></div>
  const d = device.data
  const writable = perm.can('inventory.write', d.site_id) && !d.archived_at
  const rackable = d.type_height_u > 0

  return <>
    <div className="page-header">
      <div>
        <h1>{d.name}</h1>
        <p><span>{d.manufacturer_name} {d.type_model} · {d.site_code}</span>{d.archived_at ? <Status tone="unknown">Diarsipkan</Status> : <LifecycleStatus value={d.lifecycle} />}</p>
      </div>
      {writable && <div className="form-actions">
        <Button variant="outline" onClick={() => setDialog('edit')}>Ubah perangkat</Button>
        <Button variant="outline" onClick={() => setDialog('archive')}>Arsipkan perangkat</Button>
      </div>}
    </div>
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Bagian perangkat" className="device-tabs"><TabsTrigger value="summary">Ringkasan</TabsTrigger><TabsTrigger value="location">Lokasi &amp; riwayat</TabsTrigger><TabsTrigger value="interfaces">Antarmuka</TabsTrigger><TabsTrigger value="health">Kesehatan</TabsTrigger><TabsTrigger value="bmc">BMC</TabsTrigger></TabsList>
      <TabsContent value="summary"><Section title="Ringkasan">
        <dl className="facts section-body" aria-label="Data perangkat">
          <div><dt>Nama</dt><dd>{d.name}</dd></div>
          <div><dt>Asset tag</dt><dd>{orNone(d.asset_tag)}</dd></div>
          <div><dt>Nomor seri</dt><dd>{orNone(d.serial_number)}{d.serial_number && <> ({d.serial_verified ? 'terverifikasi' : 'belum diverifikasi'})</>}</dd></div>
          <div><dt>Tipe</dt><dd>{d.manufacturer_name} {d.type_model}</dd></div>
          <div><dt>Kategori</dt><dd>{categoryLabel[d.category] ?? d.category}</dd></div>
          <div><dt>Ukuran</dt><dd>{d.type_height_u === 0 ? '0U (tidak memakai unit rack)' : `${d.type_height_u} U`}, kedalaman {d.type_depth === 'full' ? 'penuh' : 'setengah'}</dd></div>
          <div><dt>Site</dt><dd>{d.site_code}</dd></div>
          <div><dt>Pemilik</dt><dd>{orNone(d.owner_label)}</dd></div>
          <div><dt>Catatan pemasangan</dt><dd>{orNone(d.mounting_note)}</dd></div>
          <div><dt>Catatan</dt><dd className="wrap">{orNone(d.notes)}</dd></div>
          <div><dt>Dibuat</dt><dd>{formatTime(d.created_at, tz)}</dd></div>
          <div><dt>Diubah</dt><dd>{formatTime(d.updated_at, tz)}</dd></div>
          {d.archived_at && <div><dt>Diarsipkan</dt><dd>{formatTime(d.archived_at, tz)}</dd></div>}
        </dl>
      </Section></TabsContent>
      <TabsContent value="location">
        <Section title="Lokasi sekarang">
          <div className="section-body">
            {d.placement
              ? <dl className="facts">
                <div><dt>Rack</dt><dd><Link className="device-link" to={`/infrastructure/racks/${d.placement.rack_id}`}>{d.placement.rack_code}</Link> ({d.placement.rack_name}, ruangan {d.placement.room_code})</dd></div>
                <div><dt>Posisi</dt><dd>{unitRange(d.placement.start_u, d.placement.height_u)}</dd></div>
                <div><dt>Sisi</dt><dd>{faceLabel[d.placement.face]}</dd></div>
              </dl>
              : <p className="muted">{rackable ? 'Belum terpasang di rack.' : 'Perangkat 0U atau non-rack tidak memakai unit rack.'} Catatan pemasangan: {orNone(d.mounting_note)}</p>}
            {writable && rackable && <div className="form-actions panel-actions">
              <Button onClick={() => setDialog('move')}>{d.placement ? 'Pindahkan perangkat' : 'Pasang di rack'}</Button>
              {d.placement && <Button variant="outline" onClick={() => setDialog('release')}>Lepaskan dari rack</Button>}
            </div>}
          </div>
        </Section>
        <Section title="Riwayat penempatan" detail="Terbaru dulu.">
          <HistoryTable query={history} label="Riwayat penempatan perangkat" showDevice={false} />
        </Section>
      </TabsContent>
      <TabsContent value="interfaces"><InterfacesTab device={d} writable={writable} /></TabsContent>
      <TabsContent value="health"><HealthTab device={d} /></TabsContent>
      <TabsContent value="bmc"><BmcTab device={d} /></TabsContent>
    </Tabs>
    {dialog === 'edit' && <DeviceDialog device={d} onClose={() => setDialog(null)} />}
    {dialog === 'archive' && <ArchiveDialog device={d} onClose={() => setDialog(null)} />}
    {dialog === 'move' && <MoveDialog device={d} onClose={() => setDialog(null)} />}
    {dialog === 'release' && <ReleaseDialog device={d} onClose={() => setDialog(null)} />}
  </>
}
