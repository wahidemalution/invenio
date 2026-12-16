import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type IpAddress } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { InterfaceBinder } from './InterfaceBinder'
import type { FieldErrors } from './forms'
import { ipamStatusLabel, ipamStatusOptions, ipamStatusTone, validateAddress, type AddressFormValues } from './ipam'
import { fetchAll, orNone, usePermission, useSites } from './shared'
import { useVrfs } from './VlansPage'

/** Device name, with the interface when one is bound. */
export function boundText(a: Pick<IpAddress, 'device_name' | 'interface_name'>): string {
  return a.interface_name ? `${a.device_name}:${a.interface_name}` : a.device_name ?? ''
}

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['addresses', 'prefix-util', 'prefixes', 'interfaces']) void client.invalidateQueries({ queryKey: [k] })
}

export function AddressDialog({ address, siteId, onClose }: { address?: IpAddress; siteId?: string; onClose: () => void }) {
  const client = useQueryClient()
  const vrfs = useVrfs()
  const [form, setForm] = useState<AddressFormValues>({ vrf_id: address?.vrf_id ?? '', address: address?.address ?? '', status: address?.status ?? 'active', description: address?.description ?? '' })
  const [interfaceId, setInterfaceId] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [unbind, setUnbind] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => {
      if (address) {
        const binding = unbind ? { device_id: null } : deviceId ? { device_id: deviceId, interface_id: interfaceId || null } : {}
        return api.updateAddress(address.id, { row_version: address.row_version, status: v.status, description: v.description, ...binding })
      }
      return api.createAddress({ vrf_id: v.vrf_id, address: v.address, status: v.status, description: v.description, device_id: deviceId || null, interface_id: interfaceId || null })
    },
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validateAddress(form, address ? 'edit' : 'create')
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const defaultVrf = vrfs.data?.find(v => v.is_default)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{address ? `Ubah alamat ${address.address}` : 'Tambah alamat IP'}</DialogTitle>
        <DialogDescription>{address ? 'Alamat dan VRF tidak dapat diubah.' : 'Alamat harus berada di dalam prefix yang sudah ada di VRF yang dipilih.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {address
          ? <dl className="facts"><div><dt>Alamat</dt><dd className="mono">{address.address}</dd></div><div><dt>VRF</dt><dd>{address.vrf_name}</dd></div><div><dt>Prefix</dt><dd className="mono">{address.prefix}</dd></div>
            <div><dt>Dipakai oleh</dt><dd>{address.device_name ? boundText(address) : 'Belum dipakai perangkat'}</dd></div></dl>
          : <>
            <SelectField label="VRF" value={form.vrf_id} onChange={e => setForm({ ...form, vrf_id: e.target.value })}
              placeholder={defaultVrf ? `${defaultVrf.name} (bawaan)` : 'VRF bawaan'} options={(vrfs.data ?? []).filter(v => !v.is_default).map(v => ({ value: v.id, label: v.name }))} />
            <Field label="Alamat IP" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} error={errors.address} autoFocus spellCheck={false} className="mono" hint="Tanpa panjang prefix, misalnya 192.0.2.10." />
          </>}
        <SelectField label="Status" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as AddressFormValues['status'] })} options={ipamStatusOptions} />
        <Field label="Deskripsi" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} error={errors.description} maxLength={200} />
        {address?.device_id && <CheckField label="Lepaskan dari perangkat sekarang" checked={unbind} onChange={e => setUnbind(e.target.checked)} />}
        {!unbind && <InterfaceBinder siteId={address?.site_id ?? siteId} interfaceId={interfaceId} onChange={setInterfaceId} onDeviceChange={setDeviceId} idPrefix="addr" />}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : address ? 'Simpan perubahan' : 'Buat alamat'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function DeleteAddressDialog({ address, onClose }: { address: IpAddress; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({ mutationFn: () => api.deleteAddress(address.id), onSuccess: () => { refresh(client); onClose() }, onError: err => setError(errorText(err)) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Hapus alamat {address.address}</DialogTitle>
        <DialogDescription>Alamat dilepas dari VRF {address.vrf_name} dan kembali tersedia. Tindakan ini tercatat di audit.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Menghapus…' : 'Hapus alamat'}</Button>
        <Button variant="ghost" onClick={onClose}>Batal</Button>
      </div>
    </DialogContent>
  </Dialog>
}

type Dlg = { kind: 'create' } | { kind: 'edit' | 'delete'; address: IpAddress }

export function AddressesPage() {
  const perm = usePermission()
  const sites = useSites()
  const vrfs = useVrfs()
  const [params, setParams] = useSearchParams()
  const deviceId = params.get('device_id') ?? ''
  const [f, setF] = useState({ vrf_id: '', prefix_id: params.get('prefix_id') ?? '', site_id: '', status: '', unassigned: false })
  const [text, setText] = useState('')
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const prefixes = useQuery({ queryKey: ['prefixes', 'options', f.vrf_id], queryFn: () => fetchAll(c => api.prefixes({ vrf_id: f.vrf_id || undefined }, c)) })
  const filterDevice = useQuery({ queryKey: ['device', deviceId], enabled: !!deviceId, queryFn: () => api.device(deviceId) })
  const filters = { vrf_id: f.vrf_id || undefined, prefix_id: f.prefix_id || undefined, site_id: f.site_id || undefined, status: f.status || undefined, unassigned: f.unassigned, q: text.trim() || undefined, device_id: deviceId || undefined }
  const list = useInfiniteQuery({
    queryKey: ['addresses', filters],
    queryFn: ({ pageParam }) => api.addresses(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = list.data?.pages.flatMap(p => p.items) ?? []
  const writable = (a: IpAddress) => a.site_id ? perm.can('inventory.write', a.site_id) : perm.global('inventory.write')

  let body
  if (list.isPending) body = <p className="empty" role="status">Memuat alamat…</p>
  else if (list.isError) body = <div className="empty" role="alert">{errorText(list.error)} <Button variant="link" onClick={() => void list.refetch()}>Coba lagi</Button></div>
  else if (!rows.length) body = <p className="empty">Tidak ada alamat yang cocok dengan filter ini.</p>
  else body = <>
    <Table aria-label="Daftar alamat IP">
      <TableHeader><TableRow>
        <TableHead>Alamat</TableHead><TableHead>VRF</TableHead><TableHead>Prefix</TableHead><TableHead>Status</TableHead><TableHead>Terikat ke</TableHead><TableHead>Site</TableHead><TableHead className="cell-action">Aksi</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(a => <TableRow key={a.id}>
        <TableCell><strong className="mono">{a.address}</strong>{a.description && <small className="block muted">{a.description}</small>}</TableCell>
        <TableCell>{a.vrf_name}</TableCell>
        <TableCell className="mono">{a.prefix}</TableCell>
        <TableCell><Status tone={ipamStatusTone[a.status]}>{ipamStatusLabel[a.status]}</Status></TableCell>
        <TableCell>{a.device_id ? <Link className="device-link" to={`/infrastructure/devices/${a.device_id}`}>{boundText(a)}</Link> : orNone(null)}</TableCell>
        <TableCell>{a.site_code ?? 'Global'}</TableCell>
        <TableCell className="cell-action nowrap">{writable(a) && <>
          <Button size="sm" variant="ghost" aria-label={`Ubah alamat ${a.address}`} onClick={() => setDialog({ kind: 'edit', address: a })}>Ubah</Button>
          <Button size="sm" variant="ghost" aria-label={`Hapus alamat ${a.address}`} onClick={() => setDialog({ kind: 'delete', address: a })}>Hapus</Button>
        </>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {list.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
      {list.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak alamat'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Alamat IP</h1><p><span>Alokasi alamat dan penugasan ke antarmuka atau BMC.</span></p></div>
      {perm.can('inventory.write') && <Button onClick={() => setDialog({ kind: 'create' })}>Tambah alamat</Button>}
    </div>
    <Section title="Semua alamat">
      <form className="filter-bar" role="search" aria-label="Filter alamat" onSubmit={e => e.preventDefault()}>
        <Field label="Cari alamat atau deskripsi" type="search" value={text} onChange={e => setText(e.target.value)} maxLength={100} />
        <SelectField label="VRF" value={f.vrf_id} onChange={e => setF({ ...f, vrf_id: e.target.value, prefix_id: '' })} placeholder="Semua VRF" options={(vrfs.data ?? []).map(v => ({ value: v.id, label: v.name }))} />
        <SelectField label="Prefix" value={f.prefix_id} onChange={e => setF({ ...f, prefix_id: e.target.value })} placeholder="Semua prefix" options={(prefixes.data ?? []).map(p => ({ value: p.id, label: p.network }))} />
        <SelectField label="Site" value={f.site_id} onChange={e => setF({ ...f, site_id: e.target.value })} placeholder="Semua site" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Status" value={f.status} onChange={e => setF({ ...f, status: e.target.value })} placeholder="Semua status" options={ipamStatusOptions} />
        {deviceId && <div className="field"><span className="field-label">Perangkat</span>
          <span>{filterDevice.data?.name ?? 'Memuat…'} <Button type="button" size="sm" variant="outline" onClick={() => setParams({})}>Hapus filter perangkat</Button></span></div>}
        <div className="filter-toggles">
          <CheckField label="Belum dipakai perangkat" checked={f.unassigned} onChange={e => setF({ ...f, unassigned: e.target.checked })} />
        </div>
      </form>
      {body}
    </Section>
    {dialog?.kind === 'create' && <AddressDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <AddressDialog address={dialog.address} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete' && <DeleteAddressDialog address={dialog.address} onClose={() => setDialog(null)} />}
  </>
}
