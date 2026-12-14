import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type ElevationPlacement, type Rack, type RackElevation, type Reservation } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { categoryLabel, faceLabel, lifecycleLabel, placementLabel, unitRange } from './elevation'
import { Conflicts, MoveDialog } from './MoveDialog'
import { HistoryTable } from './HistoryTable'
import { RackDialog } from './RackDialog'
import { RackElevationSvg } from './RackElevationSvg'
import { EnergyUsage } from '@/features/power/EnergyUsage'
import { PowerHistory } from '@/features/power/PowerHistory'
import { coverageText, wattsText } from '@/features/power/power'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { LifecycleStatus, orNone, usePermission } from './shared'
import { validateReservation, type FieldErrors, type ReservationFormValues } from './forms'

type View = 'front' | 'rear' | 'both'
const viewLabel: Record<View, string> = { front: 'Depan', rear: 'Belakang', both: 'Berdampingan' }

function MoveLoader({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const device = useQuery({ queryKey: ['device', deviceId], queryFn: () => api.device(deviceId) })
  if (device.isError) return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent className="overlay">
    <DialogHeader><DialogTitle>Perangkat tidak dapat dimuat</DialogTitle><DialogDescription>{errorText(device.error)}</DialogDescription></DialogHeader>
    <Button variant="outline" onClick={onClose}>Tutup</Button>
  </DialogContent></Dialog>
  if (!device.data) return null
  return <MoveDialog device={device.data} onClose={onClose} />
}

function DeviceDrawer({ placement, canWrite, onMove, onClose }: { placement: ElevationPlacement; canWrite: boolean; onMove: () => void; onClose: () => void }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{placement.device_name}</DialogTitle>
        <DialogDescription>{placement.manufacturer_name} {placement.type_model}</DialogDescription>
      </DialogHeader>
      <dl className="facts">
        <div><dt>Siklus hidup</dt><dd><LifecycleStatus value={placement.lifecycle} /></dd></div>
        <div><dt>Kategori</dt><dd>{categoryLabel[placement.category] ?? placement.category}</dd></div>
        <div><dt>Posisi</dt><dd>{unitRange(placement.start_u, placement.height_u)}</dd></div>
        <div><dt>Sisi</dt><dd>{faceLabel[placement.face]}</dd></div>
        <div><dt>Asset tag</dt><dd>{orNone(placement.asset_tag)}</dd></div>
        <div><dt>Kesehatan</dt><dd>{orNone(null)}</dd></div>
      </dl>
      <div className="form-actions">
        <Button asChild><Link to={`/infrastructure/devices/${placement.device_id}`}>Buka detail perangkat</Link></Button>
        {canWrite && <Button variant="outline" onClick={onMove}>Pindahkan perangkat</Button>}
        <Button variant="ghost" onClick={onClose}>Tutup</Button>
      </div>
    </DialogContent>
  </Dialog>
}

function ReservationDialog({ rack, onClose }: { rack: Rack; onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState<ReservationFormValues>({ start_u: '', height_u: '1', face: 'full', reason: '', expires_at: '' })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const [failure, setFailure] = useState<unknown>(null)
  const create = useMutation({
    mutationFn: (body: Parameters<typeof api.createReservation>[1]) => api.createReservation(rack.id, body),
    onSuccess: () => { for (const k of ['elevation', 'racks', 'rack']) void client.invalidateQueries({ queryKey: [k] }); onClose() },
    onError: err => { setFailure(err); setError(errorText(err)) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    setError(''); setFailure(null)
    const v = validateReservation(form, rack.height_u)
    setErrors(v.ok ? {} : v.errors)
    if (v.ok) create.mutate(v.value)
  }
  const set = (k: keyof ReservationFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Reservasi unit rack {rack.code}</DialogTitle>
        <DialogDescription>Menahan unit agar tidak dipakai perangkat lain, misalnya untuk pengadaan yang sudah direncanakan.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <div className="field-row">
          <Field label="U awal (U terendah)" inputMode="numeric" value={form.start_u} onChange={set('start_u')} error={errors.start_u} autoFocus />
          <Field label="Tinggi (U)" inputMode="numeric" value={form.height_u} onChange={set('height_u')} error={errors.height_u} />
        </div>
        <SelectField label="Sisi" value={form.face} onChange={e => setForm({ ...form, face: e.target.value as ReservationFormValues['face'] })}
          options={[{ value: 'full', label: 'Penuh (depan dan belakang)' }, { value: 'front', label: 'Depan saja' }, { value: 'rear', label: 'Belakang saja' }]} />
        <TextAreaField label="Alasan" value={form.reason} onChange={set('reason')} error={errors.reason} maxLength={500} />
        <Field label="Kedaluwarsa (opsional)" type="datetime-local" value={form.expires_at} onChange={set('expires_at')} error={errors.expires_at}
          hint="Waktu setempat peramban Anda. Kosongkan jika reservasi tidak berbatas waktu." />
        <FormError>{error}</FormError>
        <Conflicts error={failure} />
        <div className="form-actions">
          <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Menyimpan…' : 'Buat reservasi'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function ReservationsPanel({ rackId, items, canWrite, onCreate }: { rackId: string; items: Reservation[]; canWrite: boolean; onCreate: () => void }) {
  const client = useQueryClient()
  const tz = useDisplayTimezone()
  const [error, setError] = useState('')
  const release = useMutation({
    mutationFn: (id: string) => api.releaseReservation(rackId, id),
    onSuccess: () => { setError(''); for (const k of ['elevation', 'racks', 'rack']) void client.invalidateQueries({ queryKey: [k] }) },
    onError: err => setError(errorText(err))
  })
  const active = items.filter(r => r.status === 'active')
  return <Section title="Reservasi" detail="Unit yang ditahan dan belum dipakai perangkat.">
    <div className="section-body">
      {canWrite && <div className="form-actions panel-actions"><Button variant="outline" size="sm" onClick={onCreate}>Tambah reservasi</Button></div>}
      <FormError>{error}</FormError>
      {!active.length ? <p className="empty">Tidak ada reservasi aktif.</p> : <Table aria-label="Reservasi aktif">
        <TableHeader><TableRow><TableHead>Unit</TableHead><TableHead>Alasan</TableHead><TableHead>Kedaluwarsa</TableHead>{canWrite && <TableHead className="cell-action">Aksi</TableHead>}</TableRow></TableHeader>
        <TableBody>{active.map(r => <TableRow key={r.id}>
          <TableCell>{unitRange(r.start_u, r.height_u)}, {faceLabel[r.face]?.split(' ')[0]}</TableCell>
          <TableCell className="wrap">{r.reason}</TableCell>
          <TableCell>{r.expires_at ? formatTime(r.expires_at, tz) : 'Tanpa batas'}</TableCell>
          {canWrite && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Lepas reservasi ${unitRange(r.start_u, r.height_u)}`}
            disabled={release.isPending} onClick={() => release.mutate(r.id)}>Lepas reservasi</Button></TableCell>}
        </TableRow>)}</TableBody>
      </Table>}
    </div>
  </Section>
}

/** Live power of one rack, from the same readings as the Daya & Termal page. */
function useRackPower(rack: Pick<Rack, 'id' | 'site_id'> | undefined, enabled: boolean) {
  return useQuery({ queryKey: ['power', rack?.site_id ?? ''], queryFn: () => api.monitoringPower({ site_id: rack!.site_id }), enabled: enabled && !!rack, refetchInterval: MONITOR_REFRESH_MS,
    select: p => p.racks.find(r => r.id === rack?.id) ?? null })
}

function RackPowerFacts({ rack }: { rack: Rack }) {
  const allowed = usePermission().can('monitoring.read', rack.site_id)
  const power = useRackPower(rack, allowed)
  const group = power.data
  const note = !allowed ? 'Anda tidak punya izin melihat pemantauan di site ini.' : power.isPending ? 'Memuat daya…' : power.isError ? 'Daya tidak dapat dimuat.'
    : group ? `${coverageText(group)}. Hanya server; switch dan PDU tidak termasuk.` : 'Belum ada server aktif di rack ini.'
  return <Section title="Daya">
    <dl className="facts section-body">
      <div><dt>Daya terpantau</dt><dd>{wattsText(group?.watts)}</dd></div>
      <div><dt>Rating (manual)</dt><dd>{rack.rated_power_w === null ? orNone(null) : `${rack.rated_power_w} W`}</dd></div>
    </dl>
    <p className="field-hint section-body">{note} Rating diisi manual dan bukan hasil pengukuran.</p>
  </Section>
}

function RackPowerTab({ rack }: { rack: Rack }) {
  const power = useRackPower(rack, true)
  return <div className="stack">
    <PowerHistory rackId={rack.id} current={power.data ?? undefined} title="Daya rack" link={false} />
    <EnergyUsage rack={rack} />
  </div>
}

function Elevation({ data, canWrite, onCreateReservation }: { data: RackElevation; canWrite: boolean; onCreateReservation: () => void }) {
  const [view, setView] = useState<View>('front')
  const [selected, setSelected] = useState<ElevationPlacement | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const { rack, placements, reservations, non_rack_devices: nonRack, free_u } = data
  const lanes = view === 'both' ? (['front', 'rear'] as const) : ([view] as const)
  const sorted = [...placements].sort((a, b) => b.start_u - a.start_u)
  return <div className="rack-layout">
    <div className="stack">
    <Section title="Elevasi rack" detail={`Nomor U dihitung ${rack.numbering === 'bottom_up' ? 'dari bawah' : 'dari atas'}. Pilih perangkat untuk melihat ringkasannya.`}>
      <div className="section-body">
        <div role="group" aria-label="Sisi rack" className="view-toggle">
          {(Object.keys(viewLabel) as View[]).map(v => <Button key={v} size="sm" variant={view === v ? 'default' : 'outline'} aria-pressed={view === v} onClick={() => setView(v)}>{viewLabel[v]}</Button>)}
        </div>
        <ul className="elev-legend" aria-label="Keterangan elevasi">
          <li><i className="sw sw-device" />Perangkat</li><li><i className="sw sw-reserved" />Dipesan</li><li><i className="sw sw-free" />Kosong</li><li><i className="sw sw-ghost" />Terisi di sisi lain</li>
        </ul>
        <div className={view === 'both' ? 'elev-grid elev-grid-both' : 'elev-grid'}>
          {lanes.map(lane => <figure key={lane} className="elev-figure">
            {view === 'both' && <figcaption>{lane === 'front' ? 'Depan' : 'Belakang'}</figcaption>}
            <RackElevationSvg rack={rack} placements={placements} reservations={reservations} lane={lane} onSelect={setSelected} />
          </figure>)}
        </div>
      </div>
    </Section>
    <Section title="Daftar penempatan" detail="Sama dengan gambar elevasi, dalam bentuk daftar untuk layar sempit dan pembaca layar.">
      {!sorted.length ? <p className="empty">Belum ada perangkat di rack ini.</p> : <ul className="placement-list" aria-label="Penempatan perangkat">
        {sorted.map(p => <li key={p.placement_id}><button type="button" onClick={() => setSelected(p)} aria-label={`Lihat ringkasan ${placementLabel(p)}`}>
          <span><strong>{p.device_name}</strong><small className="block">{p.manufacturer_name} {p.type_model} · {lifecycleLabel[p.lifecycle] ?? p.lifecycle}</small></span>
          <span className="nowrap">{unitRange(p.start_u, p.height_u)}<small className="block">{faceLabel[p.face]?.split(' ')[0]}</small></span>
        </button></li>)}
      </ul>}
    </Section>
    </div>
    <div className="rack-side">
      <Section title="Kapasitas">
        <dl className="rack-metrics section-body">
          <div><dt>Tinggi</dt><dd>{rack.height_u} U</dd></div>
          <div><dt>Terpakai</dt><dd>{rack.used_u} U</dd></div>
          <div><dt>Dipesan</dt><dd>{rack.reserved_u} U</dd></div>
          <div><dt>Bebas di kedua sisi</dt><dd>{free_u} U</dd></div>
        </dl>
      </Section>
      <RackPowerFacts rack={rack} />
      <ReservationsPanel rackId={rack.id} items={reservations} canWrite={canWrite} onCreate={onCreateReservation} />
      <Section title="Perangkat non-rack dan 0U" detail="Perangkat di site ini yang tidak memakai unit rack dan punya catatan pemasangan.">
        {!nonRack.length ? <p className="empty">Tidak ada perangkat non-rack.</p> : <ul className="plain-list section-body" aria-label="Perangkat non-rack">
          {nonRack.map(d => <li key={d.device_id}>
            <Link className="row-link" to={`/infrastructure/devices/${d.device_id}`}><strong>{d.device_name}</strong>
              <small>{d.manufacturer_name} {d.type_model} · {lifecycleLabel[d.lifecycle] ?? d.lifecycle}</small></Link>
            <span className="muted">{orNone(d.mounting_note)}</span>
          </li>)}
        </ul>}
      </Section>
    </div>
    {selected && !moving && <DeviceDrawer placement={selected} canWrite={canWrite} onClose={() => setSelected(null)} onMove={() => setMoving(selected.device_id)} />}
    {moving && <MoveLoader deviceId={moving} onClose={() => { setMoving(null); setSelected(null) }} />}
  </div>
}

export function RackDetailPage() {
  const { rackId = '' } = useParams()
  const perm = usePermission()
  const [tab, setTab] = useState('elevation')
  const [editing, setEditing] = useState(false)
  const [reserving, setReserving] = useState(false)
  const elevation = useQuery({ queryKey: ['elevation', rackId], queryFn: () => api.elevation(rackId) })
  const history = useInfiniteQuery({
    queryKey: ['rack-history', rackId],
    queryFn: ({ pageParam }) => api.rackHistory(rackId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    enabled: tab === 'history'
  })

  if (elevation.isPending) return <p className="empty" role="status">Memuat rack…</p>
  if (elevation.isError) return <div className="empty" role="alert">{errorText(elevation.error)} <Link to="/infrastructure/racks">Kembali ke daftar rack</Link></div>
  const data = elevation.data
  const rack = data.rack
  const writable = perm.can('inventory.write', rack.site_id)
  const monitor = perm.can('monitoring.read', rack.site_id)

  return <>
    <div className="page-header">
      <div>
        <h1>Rack {rack.code}</h1>
        <p><span>{rack.name} · ruangan {rack.room_code} · {rack.height_u} U</span>{rack.status === 'archived' && <Status tone="unknown">Diarsipkan</Status>}</p>
      </div>
      {writable && <div className="form-actions"><Button variant="outline" onClick={() => setEditing(true)}>Ubah rack</Button></div>}
    </div>
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Bagian rack"><TabsTrigger value="elevation">Elevasi</TabsTrigger>{monitor && <TabsTrigger value="power">Daya & energi</TabsTrigger>}<TabsTrigger value="history">Riwayat penempatan</TabsTrigger></TabsList>
      <TabsContent value="elevation"><Elevation data={data} canWrite={writable && rack.status === 'active'} onCreateReservation={() => setReserving(true)} /></TabsContent>
      {monitor && <TabsContent value="power"><RackPowerTab rack={rack} /></TabsContent>}
      <TabsContent value="history"><Section title="Riwayat penempatan" detail="Pemasangan, pemindahan, dan pelepasan yang menyentuh rack ini, terbaru dulu.">
        <HistoryTable query={history} label="Riwayat penempatan rack" showDevice />
      </Section></TabsContent>
    </Tabs>
    {editing && <RackDialog rack={rack} onClose={() => setEditing(false)} />}
    {reserving && <ReservationDialog rack={rack} onClose={() => setReserving(false)} />}
  </>
}
