import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Device, type Interface } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { cableStatusLabel, formatSpeed, interfaceKindLabel, peerText, validateInterface, type InterfaceFormValues } from './cables'
import type { FieldErrors } from './forms'
import { orNone, QueryState } from './shared'

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['interfaces', 'cables', 'device-types']) void client.invalidateQueries({ queryKey: [k] })
}

function InterfaceDialog({ device, item, onClose }: { device: Device; item?: Interface; onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState<InterfaceFormValues>({
    name: item?.name ?? '', kind: item?.kind ?? 'rj45', speed_mbps: item?.speed_mbps?.toString() ?? '',
    mac_address: item?.mac_address ?? '', description: item?.description ?? '', enabled: item?.enabled ?? true
  })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => item
      ? api.updateInterface(item.id, { row_version: item.row_version, ...v, kind: form.kind as Interface['kind'] })
      : api.createInterface(device.id, { ...v, kind: form.kind as Interface['kind'] }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validateInterface(form)
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const set = (k: 'name' | 'speed_mbps' | 'mac_address' | 'description') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{item ? `Ubah antarmuka ${item.name}` : `Tambah antarmuka di ${device.name}`}</DialogTitle>
        <DialogDescription>Status aktif adalah niat operator. Status operasional hasil pengamatan belum dicatat.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <Field label="Nama antarmuka" value={form.name} onChange={set('name')} error={errors.name} maxLength={64} autoFocus spellCheck={false} />
        <div className="field-row">
          <SelectField label="Jenis" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}
            options={Object.entries(interfaceKindLabel).map(([value, label]) => ({ value, label }))} />
          <Field label="Kecepatan (Mbps)" inputMode="numeric" value={form.speed_mbps} onChange={set('speed_mbps')} error={errors.speed_mbps} />
        </div>
        <Field label="Alamat MAC" value={form.mac_address} onChange={set('mac_address')} spellCheck={false} className="mono"
          hint="Opsional. Format aa:bb:cc:dd:ee:ff; server merapikan huruf besar dan pemisah." />
        <Field label="Deskripsi" value={form.description} onChange={set('description')} error={errors.description} maxLength={200} />
        <CheckField label="Aktif" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : item ? 'Simpan perubahan' : 'Tambah antarmuka'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function DeleteDialog({ item, onClose }: { item: Interface; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({
    mutationFn: () => api.deleteInterface(item.id),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Hapus antarmuka {item.name}</DialogTitle>
        <DialogDescription>Antarmuka dihapus dari perangkat. Tindakan ini tidak dapat dibatalkan.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Menghapus…' : 'Hapus antarmuka'}</Button>
        <Button variant="ghost" onClick={onClose}>Batal</Button>
      </div>
    </DialogContent>
  </Dialog>
}

/** Interfaces of one device. `writable` is false for read-only users and archived devices. */
export function InterfacesTab({ device, writable }: { device: Device; writable: boolean }) {
  const client = useQueryClient()
  const list = useQuery({ queryKey: ['interfaces', device.id], queryFn: () => api.interfaces(device.id) })
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'edit' | 'delete'; item: Interface } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const apply = useMutation({
    mutationFn: () => api.applyTemplates(device.id),
    onSuccess: r => {
      setError('')
      setNotice(r.created === 0 ? 'Semua antarmuka dari template sudah ada. Tidak ada yang ditambahkan.' : `${r.created} antarmuka dibuat dari template tipe.`)
      refresh(client)
    },
    onError: err => { setNotice(''); setError(errorText(err)) }
  })
  const rows = list.data?.items ?? []
  return <Section title="Antarmuka" detail="Port jaringan perangkat dan kabel yang terpasang.">
    {writable && <div className="section-toolbar">
      <span className="toolbar-actions">
        <Button size="sm" variant="outline" disabled={apply.isPending} onClick={() => { setNotice(''); apply.mutate() }}>{apply.isPending ? 'Menerapkan…' : 'Terapkan template tipe'}</Button>
        <Button size="sm" onClick={() => setDialog({ kind: 'add' })}>Tambah antarmuka</Button>
      </span>
    </div>}
    {notice && <p className="form-success" role="status">{notice}</p>}
    {error && <div className="section-body"><FormError>{error}</FormError></div>}
    <QueryState query={list} what="antarmuka" isEmpty={!rows.length}
      emptyText={writable ? 'Perangkat ini belum punya antarmuka. Tambahkan satu, atau terapkan template tipe.' : 'Perangkat ini belum punya antarmuka.'}>
      <Table aria-label="Antarmuka perangkat">
        <TableHeader><TableRow>
          <TableHead>Nama</TableHead><TableHead>Jenis</TableHead><TableHead>Kecepatan</TableHead><TableHead>MAC</TableHead><TableHead>Status</TableHead>
          <TableHead>Deskripsi</TableHead><TableHead>Kabel</TableHead>{writable && <TableHead className="cell-action">Aksi</TableHead>}
        </TableRow></TableHeader>
        <TableBody>{rows.map(i => {
          const peer = i.cable?.peer
          return <TableRow key={i.id}>
            <TableCell><strong>{i.name}</strong></TableCell>
            <TableCell>{interfaceKindLabel[i.kind] ?? i.kind}</TableCell>
            <TableCell className="nowrap">{formatSpeed(i.speed_mbps)}</TableCell>
            <TableCell className="mono">{orNone(i.mac_address)}</TableCell>
            <TableCell><Status tone={i.enabled ? 'healthy' : 'unknown'}>{i.enabled ? 'Aktif' : 'Nonaktif'}</Status></TableCell>
            <TableCell className="wrap">{orNone(i.description)}</TableCell>
            <TableCell className="wrap">{i.cable
              ? <>{peer ? <Link className="device-link" to={`/infrastructure/devices/${peer.device_id}`}>{peerText(i)}</Link> : 'Kabel tanpa ujung lain'}
                <small className="block muted">{i.cable.label ?? 'Tanpa label'} · {cableStatusLabel[i.cable.status]}</small></>
              : orNone(null)}</TableCell>
            {writable && <TableCell className="cell-action nowrap">
              <Button size="sm" variant="ghost" aria-label={`Ubah antarmuka ${i.name}`} onClick={() => setDialog({ kind: 'edit', item: i })}>Ubah</Button>
              <Button size="sm" variant="ghost" aria-label={`Hapus antarmuka ${i.name}`} disabled={i.cable !== null}
                title={i.cable ? 'Lepas kabel dulu' : undefined} onClick={() => setDialog({ kind: 'delete', item: i })}>Hapus</Button>
            </TableCell>}
          </TableRow>
        })}</TableBody>
      </Table>
    </QueryState>
    {dialog?.kind === 'add' && <InterfaceDialog device={device} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <InterfaceDialog device={device} item={dialog.item} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete' && <DeleteDialog item={dialog.item} onClose={() => setDialog(null)} />}
  </Section>
}
