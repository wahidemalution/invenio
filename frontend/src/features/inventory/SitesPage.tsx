import { Fragment, useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { api, type Room, type Site } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { countText, ListPage, ListTable, ListToolbar, RowMenu } from './ListPage'
import { NONE, QueryState, usePermission, useRooms, useSites } from './shared'

const siteStatus: Record<Site['status'], { tone: Tone; label: string }> = {
  planned: { tone: 'unknown', label: 'Planned' },
  active: { tone: 'healthy', label: 'Active' },
  decommissioned: { tone: 'critical', label: 'Decommissioned' }
}
const statusOptions = Object.entries(siteStatus).map(([value, s]) => ({ value, label: s.label }))

/** Trimmed text, or null when empty, for optional text columns. */
const nullable = (v: string) => v.trim() === '' ? null : v.trim()

function SiteDialog({ site, roomCount, onClose }: { site?: Site; roomCount?: number | null; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({
    code: site?.code ?? '', name: site?.name ?? '', timezone: site?.timezone ?? 'Asia/Jakarta',
    address: site?.address ?? '', status: site?.status ?? 'active', allow_half_depth: site?.allow_half_depth ?? true
  }))
  const [form, setForm] = useState(initial)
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
  const code = site ? site.code : form.code.trim().toUpperCase()
  const st = siteStatus[form.status]
  return <SplitEditor
    title={site ? `Edit site ${site.code}` : 'Add site'}
    description={site ? 'Site code cannot be changed.' : 'A site is a physical location, such as a data center. Rooms and racks are created within it.'}
    formId={formId} busy={save.isPending} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={site ? 'Save changes' : 'Create site'}
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview state={site ? 'Proposed changes, not saved' : 'Draft, not saved'}>
      <PreviewCard
        title={form.name.trim() || <span className="preview-empty">Unnamed site</span>}
        subtitle={code || 'No site code yet'}
        status={<Status tone={st.tone}>{st.label}</Status>}>
        <Facts label="Site preview">
          <Fact label="Site code">{code || NONE}</Fact>
          <Fact label="Time zone">{form.timezone.trim() || NONE}</Fact>
          <Fact label="Address" wide>{form.address.trim() || NONE}</Fact>
          <Fact label="Rooms">{site ? (roomCount ?? NONE) : 'Added after the site is created'}</Fact>
          {site && <Fact label="Half-depth devices">{form.allow_half_depth ? 'Allowed' : 'Not allowed'}</Fact>}
        </Facts>
        <p className="hw-caption">{code || 'Site'} › rooms › racks</p>
      </PreviewCard>
      {site && site.allow_half_depth && !form.allow_half_depth && <EditorNotice title="Half-depth devices will not be allowed.">
        When disabled, every device occupies both the front and rear faces.
      </EditorNotice>}
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Identity">
        {!site && <Field label="Site code" value={form.code} onChange={set('code')} autoFocus autoCapitalize="characters" spellCheck={false} hint="Uppercase letters, digits, or hyphens, for example DC-JKT1." />}
        <Field label="Site name" value={form.name} onChange={set('name')} maxLength={200} autoFocus={!!site} />
      </EditorSection>
      <EditorSection title="Location">
        <Field label="Time zone" value={form.timezone} onChange={set('timezone')} spellCheck={false} hint="IANA time zone name, for example Asia/Jakarta." />
        <Field label="Address" value={form.address} onChange={set('address')} />
      </EditorSection>
      <EditorSection title={site ? 'Status and policy' : 'Status'}>
        <SelectField label="Site status" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as Site['status'] })} options={statusOptions} />
        {site && <CheckField label="Allow half-depth devices" checked={form.allow_half_depth}
          onChange={e => setForm({ ...form, allow_half_depth: e.target.checked })}
          hint="When disabled, every device occupies both the front and rear faces." />}
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

function RoomDialog({ siteId, siteCode, siteName, room, onSaved, onClose }: { siteId: string; siteCode: string; siteName: string; room?: Room; onSaved: () => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({ code: room?.code ?? '', name: room?.name ?? '' }))
  const [code, setCode] = useState(initial.code)
  const [name, setName] = useState(initial.name)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => room
      ? api.updateRoom(room.id, { row_version: room.row_version, name: name.trim() })
      : api.createRoom({ site_id: siteId, code: code.trim().toUpperCase(), name: name.trim() }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['rooms'] }); void client.invalidateQueries({ queryKey: ['racks'] }); onSaved(); onClose() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if ((!room && !code.trim()) || !name.trim()) { setError('Enter the room code and name.'); return }
    setError('')
    save.mutate()
  }
  const roomCode = room ? room.code : code.trim().toUpperCase()
  return <SplitEditor
    title={room ? `Rename room ${room.code}` : `Add room to ${siteCode}`}
    description={room ? 'Only the name can be changed.' : 'Room codes must be unique within a site.'}
    formId={formId} busy={save.isPending} dirty={changed(initial, { code, name })} onClose={onClose}
    submitLabel={room ? 'Save name' : 'Create room'}
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview state={room ? 'Proposed changes, not saved' : 'Draft, not saved'}>
      <PreviewCard title={name.trim() || <span className="preview-empty">Unnamed room</span>} subtitle={`${siteCode} › ${roomCode || 'new room'}`}>
        <Facts label="Room preview">
          <Fact label="Site">{`${siteCode} · ${siteName}`}</Fact>
          <Fact label="Room code">{roomCode || NONE}</Fact>
        </Facts>
      </PreviewCard>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Room">
        {!room && <Field label="Room code" value={code} onChange={e => setCode(e.target.value)} autoFocus autoCapitalize="characters" spellCheck={false} />}
        <Field label="Room name" value={name} onChange={e => setName(e.target.value)} maxLength={200} autoFocus={!!room} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

type Editing = { kind: 'site'; site?: Site } | { kind: 'room'; site: Site; room?: Room }

function RoomTable({ site, rooms, onRename }: { site: Site; rooms: Room[]; onRename?: (room: Room) => void }) {
  return <Table aria-label={`Rooms at ${site.code}`}>
    <TableHeader><TableRow><TableHead scope="col">Room code</TableHead><TableHead scope="col">Room name</TableHead>{onRename && <TableHead scope="col" className="cell-action">Actions</TableHead>}</TableRow></TableHeader>
    <TableBody>{rooms.map(room => <TableRow key={room.id}>
      <TableCell className="mono">{room.code}</TableCell>
      <TableCell className="wrap">{room.name}</TableCell>
      {onRename && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Rename room ${site.code} · ${room.code}`} onClick={() => onRename(room)}>Rename</Button></TableCell>}
    </TableRow>)}</TableBody>
  </Table>
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

export function SitesPage() {
  const perm = usePermission()
  const sites = useSites()
  const rooms = useRooms()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const roomsOf = (id: string) => (rooms.data ?? []).filter(r => r.site_id === id)
  const setExpanded = (id: string, on: boolean) => setOpen(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next })

  const text = search.trim().toLowerCase()
  const hit = (x: { code: string; name: string }) => x.code.toLowerCase().includes(text) || x.name.toLowerCase().includes(text)
  const rows = (sites.data ?? []).filter(s => (!status || s.status === status) && (!text || hit(s) || roomsOf(s.id).some(hit)))
  // Without the rooms a search has only seen the sites, so it cannot say that nothing matches.
  const roomsUnknown = !!text && !rooms.data
  const filtered = !!(text || status)
  const clear = () => { setSearch(''); setStatus('') }
  const writes = (sites.data ?? []).some(s => perm.can('inventory.write', s.id))
  const columns = [{ label: 'Site' }, { label: 'Time zone' }, { label: 'Address' }, { label: 'Rooms' }, { label: 'Half-depth devices' }, { label: 'Status' }, ...(writes ? [{ label: 'Actions', className: 'cell-action' }] : [])]
  const total = countText(rows.length, sites.data?.length ?? 0, 'site', 'sites')

  return <ListPage dialogOpen={editing !== null}>
    <div className="page-header">
      <div><h1>Sites &amp; Rooms</h1><p>Manage datacenter sites and their rooms.</p></div>
      {perm.global('inventory.write') && <Button onClick={() => setEditing({ kind: 'site' })}>Add site</Button>}
    </div>
    <Card className="section">
      <ListToolbar label="Search and filter sites" filtered={filtered} onClear={clear}
        count={!sites.isSuccess || roomsUnknown ? '' : rooms.data && !filtered ? `${total} · ${count(rows.reduce((n, s) => n + roomsOf(s.id).length, 0), 'room')}` : total}>
        <Field label="Search sites or rooms" placeholder="Search sites or rooms" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Status" value={status} onChange={e => setStatus(e.target.value)} placeholder="All statuses" options={statusOptions} />
      </ListToolbar>
      <ListTable label="Sites" what="sites" className="sites-table" columns={columns} query={sites.isSuccess && roomsUnknown && !rows.length ? rooms : sites} isEmpty={!rows.length} filtered={filtered} onClear={clear}
        emptyText="No sites in your scope yet." noMatchText="No sites match your filters.">
        <TableBody>{rows.map(site => {
          const writable = perm.can('inventory.write', site.id)
          const list = roomsOf(site.id)
          const st = siteStatus[site.status]
          const expanded = open.has(site.id)
          return <Fragment key={site.id}>
            <TableRow>
              <TableCell><div className="disclosure">
                <Button variant="ghost" size="icon-sm" aria-expanded={expanded} aria-label={`Rooms at ${site.code}`} title={expanded ? 'Hide rooms' : 'Show rooms'} onClick={() => setExpanded(site.id, !expanded)}><ChevronRight /></Button>
                <div className="identity"><strong>{site.name}</strong>{site.code !== site.name && <small>{site.code}</small>}</div>
              </div></TableCell>
              <TableCell>{site.timezone}</TableCell>
              <TableCell className="wrap">{site.address || <span className="muted">Not set</span>}</TableCell>
              <TableCell>{rooms.data ? count(list.length, 'room') : NONE}</TableCell>
              <TableCell>{site.allow_half_depth ? 'Allowed' : 'Not allowed'}</TableCell>
              <TableCell><Status tone={st.tone}>{st.label}</Status></TableCell>
              {writes && <TableCell className="cell-action">{writable && <div className="list-actions">
                <Button size="sm" variant="outline" aria-label={`Add room to ${site.code}`} onClick={() => setEditing({ kind: 'room', site })}>Add room</Button>
                <RowMenu of={site.code} editLabel="Edit site" onEdit={() => setEditing({ kind: 'site', site })} />
              </div>}</TableCell>}
            </TableRow>
            {expanded && <TableRow className="nested-row"><TableCell colSpan={columns.length}><div className="nested-box">
              <QueryState query={rooms} what="rooms" isEmpty={!list.length} emptyText="No rooms yet.">
                <RoomTable site={site} rooms={list} onRename={writable ? room => setEditing({ kind: 'room', site, room }) : undefined} />
              </QueryState>
            </div></TableCell></TableRow>}
          </Fragment>
        })}</TableBody>
      </ListTable>
    </Card>
    {editing?.kind === 'site' && <SiteDialog site={editing.site} roomCount={editing.site && rooms.data ? roomsOf(editing.site.id).length : null} onClose={() => setEditing(null)} />}
    {editing?.kind === 'room' && <RoomDialog siteId={editing.site.id} siteCode={editing.site.code} siteName={editing.site.name} room={editing.room}
      onSaved={() => setExpanded(editing.site.id, true)} onClose={() => setEditing(null)} />}
  </ListPage>
}
