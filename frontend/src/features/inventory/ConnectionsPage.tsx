import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Cable } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { cableEndText, cableStatusLabel, pickerOption, validateCable } from './cables'
import type { FieldErrors } from './forms'
import { orNone, usePermission, useSites } from './shared'

const statusOptions = Object.entries(cableStatusLabel).map(([value, label]) => ({ value, label }))

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['cables', 'interfaces']) void client.invalidateQueries({ queryKey: [k] })
}

/** Search a device of the site, then pick one of its interfaces. Connected interfaces stay listed but disabled. */
export function EndPicker({ end, siteId, interfaceId, takenElsewhere, error, onChange }: {
  end: 'A' | 'B'; siteId: string; interfaceId: string; takenElsewhere: string; error?: string; onChange: (interfaceId: string) => void
}) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [deviceId, setDeviceId] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const devices = useQuery({
    queryKey: ['devices', 'picker', siteId, q],
    enabled: !!siteId,
    queryFn: () => api.devices({ site_id: siteId, q: q || undefined }),
    select: page => page.items
  })
  const ifaces = useQuery({ queryKey: ['interfaces', deviceId], enabled: !!deviceId, queryFn: () => api.interfaces(deviceId), select: p => p.items })
  return <fieldset className="end-picker">
    <legend>Ujung {end}</legend>
    <Field label={`Cari perangkat ${end}`} type="search" value={search} onChange={e => setSearch(e.target.value)} disabled={!siteId}
      hint={!siteId ? 'Pilih site dulu.' : undefined} maxLength={100} />
    <SelectField label={`Perangkat ${end}`} value={deviceId} disabled={!siteId}
      onChange={e => { setDeviceId(e.target.value); onChange('') }}
      placeholder={devices.isPending && !!siteId ? 'Memuat perangkat…' : 'Pilih perangkat'}
      options={(devices.data ?? []).map(d => ({ value: d.id, label: d.name }))} />
    {devices.isError && <p className="form-error" role="alert">{errorText(devices.error)}</p>}
    {devices.data && !devices.data.length && <p className="field-hint">Tidak ada perangkat yang cocok di site ini.</p>}
    <div className="field">
      <label htmlFor={`iface-${end}`}>Antarmuka {end}</label>
      <select id={`iface-${end}`} className="native-select" value={interfaceId} disabled={!deviceId || ifaces.isPending}
        aria-invalid={error ? true : undefined} onChange={e => onChange(e.target.value)}>
        <option value="">{!deviceId ? 'Pilih perangkat dulu' : ifaces.isPending ? 'Memuat antarmuka…' : 'Pilih antarmuka'}</option>
        {(ifaces.data ?? []).map(i => { const o = pickerOption(i, takenElsewhere); return <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option> })}
      </select>
      {ifaces.isError && <p className="form-error" role="alert">{errorText(ifaces.error)}</p>}
      {ifaces.data && !ifaces.data.length && <p className="field-hint">Perangkat ini belum punya antarmuka.</p>}
      {error && <p className="field-error">{error}</p>}
    </div>
  </fieldset>
}

function CreateCableDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const [siteId, setSiteId] = useState('')
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [label, setLabel] = useState('')
  const [status, setStatus] = useState<Cable['status']>('connected')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => api.createCable({ ...v, status }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validateCable({ a, b, label })
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = read()
    if (v) create.mutate(v)
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-wide">
      <DialogHeader>
        <DialogTitle>Hubungkan kabel</DialogTitle>
        <DialogDescription>Kedua antarmuka harus berada di site yang sama dan belum punya kabel.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <SelectField label="Site" value={siteId} onChange={e => { setSiteId(e.target.value); setA(''); setB('') }}
          placeholder={sites.isPending ? 'Memuat site…' : 'Pilih site'} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
        <div className="end-grid" key={siteId}>
          <EndPicker end="A" siteId={siteId} interfaceId={a} takenElsewhere={b} error={errors.a} onChange={setA} />
          <EndPicker end="B" siteId={siteId} interfaceId={b} takenElsewhere={a} error={errors.b} onChange={setB} />
        </div>
        <div className="field-row">
          <Field label="Label kabel" value={label} onChange={e => setLabel(e.target.value)} error={errors.label} maxLength={100} hint="Opsional. Harus unik di dalam site." />
          <SelectField label="Status kabel" value={status} onChange={e => setStatus(e.target.value as Cable['status'])} options={statusOptions} />
        </div>
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={create.isPending || !siteId}>{create.isPending ? 'Menyimpan…' : 'Hubungkan kabel'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function EditCableDialog({ cable, onClose }: { cable: Cable; onClose: () => void }) {
  const client = useQueryClient()
  const [label, setLabel] = useState(cable.label ?? '')
  const [status, setStatus] = useState(cable.status)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => api.updateCable(cable.id, { row_version: cable.row_version, label: label.trim() === '' ? null : label.trim(), status }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Ubah kabel {cableEndText(cable.a)} ke {cableEndText(cable.b)}</DialogTitle>
        <DialogDescription>Ujung kabel tidak dapat dipindah. Lepas kabel lalu hubungkan yang baru.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" noValidate onSubmit={e => {
        e.preventDefault(); setError('')
        if ([...label.trim()].length > 100) { setError('Label maksimal 100 karakter.'); return }
        save.mutate()
      }}>
        <Field label="Label kabel" value={label} onChange={e => setLabel(e.target.value)} maxLength={100} autoFocus />
        <SelectField label="Status kabel" value={status} onChange={e => setStatus(e.target.value as Cable['status'])} options={statusOptions} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : 'Simpan perubahan'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function DisconnectDialog({ cable, onClose }: { cable: Cable; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({
    mutationFn: () => api.deleteCable(cable.id),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Lepas kabel {cable.label ?? 'tanpa label'}</DialogTitle>
        <DialogDescription>{cableEndText(cable.a)} dan {cableEndText(cable.b)} tidak lagi terhubung. Kedua antarmuka menjadi bebas. Perubahan tercatat di audit.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Melepas…' : 'Lepas kabel'}</Button>
        <Button variant="ghost" onClick={onClose}>Batal</Button>
      </div>
    </DialogContent>
  </Dialog>
}

export function ConnectionsPage() {
  const perm = usePermission()
  const sites = useSites()
  const [params, setParams] = useSearchParams()
  const deviceId = params.get('device_id') ?? ''
  const [siteId, setSiteId] = useState('')
  const [status, setStatus] = useState('')
  const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'edit' | 'disconnect'; cable: Cable } | null>(null)
  const filters = { site_id: siteId || undefined, device_id: deviceId || undefined, status: status || undefined }
  const cables = useInfiniteQuery({
    queryKey: ['cables', filters],
    queryFn: ({ pageParam }) => api.cables(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const filterDevice = useQuery({ queryKey: ['device', deviceId], enabled: !!deviceId, queryFn: () => api.device(deviceId) })
  const rows = cables.data?.pages.flatMap(p => p.items) ?? []
  const siteCode = (id: string) => sites.data?.find(s => s.id === id)?.code ?? orNone(null)
  const writable = (c: Cable) => perm.can('inventory.write', c.site_id)

  let body
  if (cables.isPending) body = <p className="empty" role="status">Memuat kabel…</p>
  else if (cables.isError) body = <div className="empty" role="alert">{errorText(cables.error)} <Button variant="link" onClick={() => void cables.refetch()}>Coba lagi</Button></div>
  else if (!rows.length) body = <p className="empty">Tidak ada kabel yang cocok dengan filter ini.</p>
  else body = <>
    <Table aria-label="Daftar kabel">
      <TableHeader><TableRow>
        <TableHead>Label</TableHead><TableHead>Ujung A</TableHead><TableHead>Ujung B</TableHead><TableHead>Status</TableHead><TableHead>Site</TableHead><TableHead className="cell-action">Aksi</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(c => <TableRow key={c.id}>
        <TableCell><strong>{c.label ?? 'Tanpa label'}</strong></TableCell>
        <TableCell><Link className="device-link" to={`/infrastructure/devices/${c.a.device_id}`}>{cableEndText(c.a)}</Link></TableCell>
        <TableCell><Link className="device-link" to={`/infrastructure/devices/${c.b.device_id}`}>{cableEndText(c.b)}</Link></TableCell>
        <TableCell><Status tone={c.status === 'connected' ? 'healthy' : 'unknown'}>{cableStatusLabel[c.status]}</Status></TableCell>
        <TableCell>{siteCode(c.site_id)}</TableCell>
        <TableCell className="cell-action nowrap">{writable(c) && <>
          <Button size="sm" variant="ghost" aria-label={`Ubah kabel ${c.label ?? cableEndText(c.a)}`} onClick={() => setDialog({ kind: 'edit', cable: c })}>Ubah</Button>
          <Button size="sm" variant="ghost" aria-label={`Lepas kabel ${c.label ?? cableEndText(c.a)}`} onClick={() => setDialog({ kind: 'disconnect', cable: c })}>Lepas</Button>
        </>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {cables.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void cables.fetchNextPage()} disabled={cables.isFetchingNextPage}>
      {cables.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak kabel'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Koneksi</h1><p><span>Kabel, endpoint, label, dan status.</span></p></div>
      {perm.can('inventory.write') && <Button onClick={() => setDialog({ kind: 'create' })}>Hubungkan kabel</Button>}
    </div>
    <Section title="Semua kabel">
      <form className="filter-bar" aria-label="Filter kabel" onSubmit={e => e.preventDefault()}>
        <SelectField label="Site" value={siteId} onChange={e => setSiteId(e.target.value)} placeholder="Semua site" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Status" value={status} onChange={e => setStatus(e.target.value)} placeholder="Semua status" options={statusOptions} />
        {deviceId && <div className="field">
          <span className="field-label">Perangkat</span>
          <span>{filterDevice.data?.name ?? 'Memuat…'} <Button type="button" size="sm" variant="outline" onClick={() => setParams({})}>Hapus filter perangkat</Button></span>
        </div>}
      </form>
      {body}
    </Section>
    {dialog?.kind === 'create' && <CreateCableDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <EditCableDialog cable={dialog.cable} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'disconnect' && <DisconnectDialog cable={dialog.cable} onClose={() => setDialog(null)} />}
  </>
}
