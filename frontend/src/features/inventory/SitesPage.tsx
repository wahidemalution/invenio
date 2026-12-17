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
  planned: { tone: 'unknown', label: 'Planned' },
  active: { tone: 'healthy', label: 'Active' },
  decommissioned: { tone: 'critical', label: 'Decommissioned' }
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
    if ((!site && !form.code.trim()) || !form.name.trim() || !form.timezone.trim()) { setError('Enter the code, name, and time zone.'); return }
    setError('')
    save.mutate()
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{site ? `Edit site ${site.code}` : 'Add site'}</DialogTitle>
        <DialogDescription>{site ? 'Site code cannot be changed.' : 'A site is a physical location, such as a data center. Rooms and racks are created within it.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!site && <Field label="Site code" value={form.code} onChange={set('code')} autoFocus autoCapitalize="characters" spellCheck={false} hint="Uppercase letters, digits, or hyphens, for example DC-JKT1." />}
        <Field label="Site name" value={form.name} onChange={set('name')} maxLength={200} autoFocus={!!site} />
        <Field label="Time zone" value={form.timezone} onChange={set('timezone')} spellCheck={false} hint="IANA time zone name, for example Asia/Jakarta." />
        <Field label="Address" value={form.address} onChange={set('address')} />
        <SelectField label="Site status" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as Site['status'] })} options={statusOptions} />
        {site && <CheckField label="Allow half-depth devices" checked={form.allow_half_depth}
          onChange={e => setForm({ ...form, allow_half_depth: e.target.checked })}
          hint="When disabled, every device occupies both the front and rear faces." />}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : site ? 'Save changes' : 'Create site'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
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
    if ((!room && !code.trim()) || !name.trim()) { setError('Enter the room code and name.'); return }
    setError('')
    save.mutate()
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{room ? `Rename room ${room.code}` : `Add room to ${siteCode}`}</DialogTitle>
        <DialogDescription>{room ? 'Only the name can be changed.' : 'Room codes must be unique within a site.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!room && <Field label="Room code" value={code} onChange={e => setCode(e.target.value)} autoFocus autoCapitalize="characters" spellCheck={false} />}
        <Field label="Room name" value={name} onChange={e => setName(e.target.value)} maxLength={200} autoFocus={!!room} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : room ? 'Save name' : 'Create room'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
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
      <div><h1>Sites &amp; Rooms</h1><p><span>Sites and rooms with their time zones.</span></p></div>
      {perm.global('inventory.write') && <Button onClick={() => setEditing({ kind: 'site' })}>Add site</Button>}
    </div>
    <QueryState query={sites} what="sites" isEmpty={!sites.data?.length} emptyText="No sites in your scope yet.">
      <div className="stack">
        {sites.data?.map(site => {
          const writable = perm.can('inventory.write', site.id)
          const list = roomsOf(site.id)
          const st = siteStatus[site.status]
          return <Section key={site.id} title={`${site.code} · ${site.name}`}
            detail={`Time zone ${site.timezone}. Address: ${orNone(site.address)}`}>
            <div className="section-toolbar">
              <Status tone={st.tone}>{st.label}</Status>
              <span className="muted">{site.allow_half_depth ? 'Half-depth devices allowed' : 'Every device occupies both rack faces'}</span>
              {writable && <span className="toolbar-actions">
                <Button size="sm" variant="outline" onClick={() => setEditing({ kind: 'site', site })}>Edit site {site.code}</Button>
                <Button size="sm" variant="outline" onClick={() => setEditing({ kind: 'room', site })}>Add room</Button>
              </span>}
            </div>
            <QueryState query={rooms} what="rooms" isEmpty={!list.length} emptyText="No rooms at this site yet.">
              <Table aria-label={`Rooms at ${site.code}`}>
                <TableHeader><TableRow><TableHead>Code</TableHead><TableHead>Name</TableHead>{writable && <TableHead className="cell-action">Actions</TableHead>}</TableRow></TableHeader>
                <TableBody>{list.map(room => <TableRow key={room.id}>
                  <TableCell className="mono">{room.code}</TableCell>
                  <TableCell>{room.name}</TableCell>
                  {writable && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Rename room ${room.code}`} onClick={() => setEditing({ kind: 'room', site, room })}>Rename</Button></TableCell>}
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
