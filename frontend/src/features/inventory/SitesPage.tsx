import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Room, type Site } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { orNone, QueryState, usePermission, useRooms, useSites } from './shared'

const siteStatus: Record<Site['status'], { tone: Tone; label: string }> = {
  planned: { tone: 'unknown', label: 'Direncanakan' },
  active: { tone: 'healthy', label: 'Aktif' },
  decommissioned: { tone: 'critical', label: 'Dinonaktifkan' }
}
const statusOptions = Object.entries(siteStatus).map(([value, s]) => ({ value, label: s.label }))

/** Trimmed text, or null when empty, for optional text columns. */
const nullable = (v: string) => v.trim() === '' ? null : v.trim()

function SiteDialog({ site, onClose }: { site?: Site; onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState({
    code: site?.code ?? '', name: site?.name ?? '', timezone: site?.timezone ?? 'Asia/Jakarta',
    address: site?.address ?? '', status: site?.status ?? 'active', allow_half_depth: site?.allow_half_depth ?? true
  })
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => site
      ? api.updateSite(site.id, {
        row_version: site.row_version, name: form.name.trim(), timezone: form.timezone.trim(), address: nullable(form.address),
        status: form.status, allow_half_depth: form.allow_half_depth
      })
      : api.createSite({ code: form.code.trim().toUpperCase(), name: form.name.trim(), timezone: form.timezone.trim(), address: nullable(form.address), status: form.status }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['sites'] }); onClose() },
    onError: err => setError(errorText(err))
  })
  const set = (k: 'code' | 'name' | 'timezone' | 'address') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

  function submit(e: FormEvent) {
    e.preventDefault()
    if ((!site && !form.code.trim()) || !form.name.trim() || !form.timezone.trim()) { setError('Isi kode, nama, dan zona waktu.'); return }
    setError('')
    save.mutate()
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{site ? `Ubah site ${site.code}` : 'Tambah site'}</DialogTitle>
        <DialogDescription>{site ? 'Kode site tidak dapat diubah.' : 'Site adalah lokasi fisik, misalnya data center. Ruangan dan rack dibuat di dalamnya.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!site && <Field label="Kode site" value={form.code} onChange={set('code')} autoFocus autoCapitalize="characters" spellCheck={false} hint="Huruf besar, angka, atau tanda hubung, misalnya DC-JKT1." />}
        <Field label="Nama site" value={form.name} onChange={set('name')} maxLength={200} autoFocus={!!site} />
        <Field label="Zona waktu" value={form.timezone} onChange={set('timezone')} spellCheck={false} hint="Nama zona IANA, misalnya Asia/Jakarta." />
        <Field label="Alamat" value={form.address} onChange={set('address')} />
        <SelectField label="Status site" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as Site['status'] })} options={statusOptions} />
        {site && <CheckField label="Izinkan perangkat setengah kedalaman" checked={form.allow_half_depth}
          onChange={e => setForm({ ...form, allow_half_depth: e.target.checked })}
          hint="Jika dimatikan, setiap perangkat menempati sisi depan dan belakang sekaligus." />}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : site ? 'Simpan perubahan' : 'Buat site'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function RoomDialog({ siteId, siteCode, room, onClose }: { siteId: string; siteCode: string; room?: Room; onClose: () => void }) {
  const client = useQueryClient()
  const [code, setCode] = useState(room?.code ?? '')
  const [name, setName] = useState(room?.name ?? '')
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => room
      ? api.updateRoom(room.id, { row_version: room.row_version, name: name.trim() })
      : api.createRoom({ site_id: siteId, code: code.trim().toUpperCase(), name: name.trim() }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['rooms'] }); void client.invalidateQueries({ queryKey: ['racks'] }); onClose() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if ((!room && !code.trim()) || !name.trim()) { setError('Isi kode dan nama ruangan.'); return }
    setError('')
    save.mutate()
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{room ? `Ubah nama ruangan ${room.code}` : `Tambah ruangan di ${siteCode}`}</DialogTitle>
        <DialogDescription>{room ? 'Hanya nama yang dapat diubah.' : 'Kode ruangan harus unik di dalam site.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!room && <Field label="Kode ruangan" value={code} onChange={e => setCode(e.target.value)} autoFocus autoCapitalize="characters" spellCheck={false} />}
        <Field label="Nama ruangan" value={name} onChange={e => setName(e.target.value)} maxLength={200} autoFocus={!!room} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : room ? 'Simpan nama' : 'Buat ruangan'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

type Editing = { kind: 'site'; site?: Site } | { kind: 'room'; site: Site; room?: Room }

export function SitesPage() {
  const perm = usePermission()
  const sites = useSites()
  const rooms = useRooms()
  const [editing, setEditing] = useState<Editing | null>(null)
  const roomsOf = (id: string) => (rooms.data ?? []).filter(r => r.site_id === id)

  return <>
    <div className="page-header">
      <div><h1>Site &amp; Ruangan</h1><p><span>Daftar site dan ruangan beserta zona waktunya.</span></p></div>
      {perm.global('inventory.write') && <Button onClick={() => setEditing({ kind: 'site' })}>Tambah site</Button>}
    </div>
    <QueryState query={sites} what="site" isEmpty={!sites.data?.length} emptyText="Belum ada site dalam cakupan Anda.">
      <div className="stack">
        {sites.data?.map(site => {
          const writable = perm.can('inventory.write', site.id)
          const list = roomsOf(site.id)
          const st = siteStatus[site.status]
          return <Section key={site.id} title={`${site.code} · ${site.name}`}
            detail={`Zona waktu ${site.timezone}. Alamat: ${orNone(site.address)}`}>
            <div className="section-toolbar">
              <Status tone={st.tone}>{st.label}</Status>
              <span className="muted">{site.allow_half_depth ? 'Perangkat setengah kedalaman diizinkan' : 'Setiap perangkat memakai kedua sisi rack'}</span>
              {writable && <span className="toolbar-actions">
                <Button size="sm" variant="outline" onClick={() => setEditing({ kind: 'site', site })}>Ubah site {site.code}</Button>
                <Button size="sm" variant="outline" onClick={() => setEditing({ kind: 'room', site })}>Tambah ruangan</Button>
              </span>}
            </div>
            <QueryState query={rooms} what="ruangan" isEmpty={!list.length} emptyText="Belum ada ruangan di site ini.">
              <Table aria-label={`Ruangan di ${site.code}`}>
                <TableHeader><TableRow><TableHead>Kode</TableHead><TableHead>Nama</TableHead>{writable && <TableHead className="cell-action">Aksi</TableHead>}</TableRow></TableHeader>
                <TableBody>{list.map(room => <TableRow key={room.id}>
                  <TableCell className="mono">{room.code}</TableCell>
                  <TableCell>{room.name}</TableCell>
                  {writable && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Ubah nama ruangan ${room.code}`} onClick={() => setEditing({ kind: 'room', site, room })}>Ubah nama</Button></TableCell>}
                </TableRow>)}</TableBody>
              </Table>
            </QueryState>
          </Section>
        })}
      </div>
    </QueryState>
    {editing?.kind === 'site' && <SiteDialog site={editing.site} onClose={() => setEditing(null)} />}
    {editing?.kind === 'room' && <RoomDialog siteId={editing.site.id} siteCode={editing.site.code} room={editing.room} onClose={() => setEditing(null)} />}
  </>
}
