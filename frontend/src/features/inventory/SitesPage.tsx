import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Room, type Site } from '@/api/client'
import { Button } from '@/components/ui/button'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { NONE, orNone, QueryState, usePermission, useRooms, useSites } from './shared'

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

function RoomDialog({ siteId, siteCode, siteName, room, onClose }: { siteId: string; siteCode: string; siteName: string; room?: Room; onClose: () => void }) {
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
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['rooms'] }); void client.invalidateQueries({ queryKey: ['racks'] }); onClose() },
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
    {editing?.kind === 'site' && <SiteDialog site={editing.site} roomCount={editing.site && rooms.data ? roomsOf(editing.site.id).length : null} onClose={() => setEditing(null)} />}
    {editing?.kind === 'room' && <RoomDialog siteId={editing.site.id} siteCode={editing.site.code} siteName={editing.site.name} room={editing.room} onClose={() => setEditing(null)} />}
  </>
}
