import { useEffect, useId, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Cable } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorSection, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { cableEndText, cableStatusLabel, pickerOption, validateCable } from './cables'
import type { FieldErrors } from './forms'
import { CablePreview, type CableEndDraft } from './networkPreviews'
import { orNone, usePermission, useSites } from './shared'

const statusOptions = Object.entries(cableStatusLabel).map(([value, label]) => ({ value, label }))

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['cables', 'interfaces']) void client.invalidateQueries({ queryKey: [k] })
}

/** Search a device of the site, then pick one of its interfaces. Connected interfaces stay listed but disabled. */
export function EndPicker({ end, siteId, interfaceId, takenElsewhere, error, onChange, onPick }: {
  end: 'A' | 'B'; siteId: string; interfaceId: string; takenElsewhere: string; error?: string; onChange: (interfaceId: string) => void
  /** Names of the chosen device and interface, for a preview. */
  onPick?: (pick: CableEndDraft) => void
}) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [deviceName, setDeviceName] = useState<string | null>(null)
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const devices = useQuery({
    queryKey: ['devices', 'picker', siteId, q],
    enabled: !!siteId,
    queryFn: () => api.devices({ site_id: siteId, q: q || undefined }),
    select: page => page.items
  })
  const ifaces = useQuery({ queryKey: ['interfaces', deviceId], enabled: !!deviceId, queryFn: () => api.interfaces(deviceId), select: p => p.items })
  return <fieldset className="end-picker">
    <legend>End {end}</legend>
    <Field label={`Search device ${end}`} type="search" value={search} onChange={e => setSearch(e.target.value)} disabled={!siteId}
      hint={!siteId ? 'Select a site first.' : undefined} maxLength={100} />
    <SelectField label={`Device ${end}`} value={deviceId} disabled={!siteId}
      onChange={e => {
        const name = (devices.data ?? []).find(d => d.id === e.target.value)?.name ?? null
        setDeviceId(e.target.value); setDeviceName(name); onChange('')
        onPick?.({ device: name, iface: null })
      }}
      placeholder={devices.isPending && !!siteId ? 'Loading devices…' : 'Select a device'}
      options={(devices.data ?? []).map(d => ({ value: d.id, label: d.name }))} />
    {devices.isError && <p className="form-error" role="alert">{errorText(devices.error)}</p>}
    {devices.data && !devices.data.length && <p className="field-hint">No matching devices at this site.</p>}
    <div className="field">
      <label htmlFor={`iface-${end}`}>Interface {end}</label>
      <select id={`iface-${end}`} className="native-select" value={interfaceId} disabled={!deviceId || ifaces.isPending}
        aria-invalid={error ? true : undefined} onChange={e => {
          onChange(e.target.value)
          onPick?.({ device: deviceName, iface: (ifaces.data ?? []).find(i => i.id === e.target.value)?.name ?? null })
        }}>
        <option value="">{!deviceId ? 'Select a device first' : ifaces.isPending ? 'Loading interfaces…' : 'Select an interface'}</option>
        {(ifaces.data ?? []).map(i => { const o = pickerOption(i, takenElsewhere); return <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option> })}
      </select>
      {ifaces.isError && <p className="form-error" role="alert">{errorText(ifaces.error)}</p>}
      {ifaces.data && !ifaces.data.length && <p className="field-hint">This device has no interfaces yet.</p>}
      {error && <p className="field-error">{error}</p>}
    </div>
  </fieldset>
}

const noEnd: CableEndDraft = { device: null, iface: null }

export function CreateCableDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const formId = useId()
  const [siteId, setSiteId] = useState('')
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [endA, setEndA] = useState<CableEndDraft>(noEnd)
  const [endB, setEndB] = useState<CableEndDraft>(noEnd)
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
  const site = sites.data?.find(s => s.id === siteId)
  const dirty = changed({ siteId: '', a: '', b: '', endA: noEnd, endB: noEnd, label: '', status: 'connected' }, { siteId, a, b, endA, endB, label, status })
  return <SplitEditor
    title="Connect cable"
    description="Both interfaces must belong to the same site and have no connected cable."
    formId={formId} busy={create.isPending} canSubmit={!!siteId} dirty={dirty} onClose={onClose}
    submitLabel="Connect cable"
    footerNote="Nothing is saved until you select the button."
    preview={<CablePreview a={{ device: endA.device, iface: a ? endA.iface : null }} b={{ device: endB.device, iface: b ? endB.iface : null }}
      label={label} status={status} site={site ? `${site.code} · ${site.name}` : null} editing={false} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Endpoints">
        <SelectField label="Site" value={siteId} onChange={e => { setSiteId(e.target.value); setA(''); setB(''); setEndA(noEnd); setEndB(noEnd) }}
          placeholder={sites.isPending ? 'Loading sites…' : 'Select a site'} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
        <div className="end-grid" key={siteId}>
          <EndPicker end="A" siteId={siteId} interfaceId={a} takenElsewhere={b} error={errors.a} onChange={setA} onPick={setEndA} />
          <EndPicker end="B" siteId={siteId} interfaceId={b} takenElsewhere={a} error={errors.b} onChange={setB} onPick={setEndB} />
        </div>
      </EditorSection>
      <EditorSection title="Cable">
        <div className="field-row">
          <Field label="Cable label" value={label} onChange={e => setLabel(e.target.value)} error={errors.label} maxLength={100} hint="Optional. Must be unique within the site." />
          <SelectField label="Cable status" value={status} onChange={e => setStatus(e.target.value as Cable['status'])} options={statusOptions} />
        </div>
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

export function EditCableDialog({ cable, onClose }: { cable: Cable; onClose: () => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const formId = useId()
  const [initial] = useState(() => ({ label: cable.label ?? '', status: cable.status }))
  const [label, setLabel] = useState(initial.label)
  const [status, setStatus] = useState(initial.status)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => api.updateCable(cable.id, { row_version: cable.row_version, label: label.trim() === '' ? null : label.trim(), status }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  const site = sites.data?.find(s => s.id === cable.site_id)
  return <SplitEditor
    title={`Edit cable from ${cableEndText(cable.a)} to ${cableEndText(cable.b)}`}
    description="Cable endpoints cannot be changed. Disconnect the cable and create a new connection."
    formId={formId} busy={save.isPending} dirty={changed(initial, { label, status })} onClose={onClose}
    submitLabel="Save changes"
    footerNote="Nothing is saved until you select the button."
    preview={<CablePreview a={{ device: cable.a.device_name, iface: cable.a.interface_name }} b={{ device: cable.b.device_name, iface: cable.b.interface_name }}
      label={label} status={status} site={site ? `${site.code} · ${site.name}` : null} editing />}>
    <form id={formId} noValidate onSubmit={e => {
      e.preventDefault(); setError('')
      if ([...label.trim()].length > 100) { setError('Label must be at most 100 characters.'); return }
      save.mutate()
    }}>
      <EditorSection title="Cable">
        <Field label="Cable label" value={label} onChange={e => setLabel(e.target.value)} maxLength={100} autoFocus />
        <SelectField label="Cable status" value={status} onChange={e => setStatus(e.target.value as Cable['status'])} options={statusOptions} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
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
        <DialogTitle>Disconnect cable {cable.label ?? 'unlabeled'}</DialogTitle>
        <DialogDescription>{cableEndText(cable.a)} and {cableEndText(cable.b)} will no longer be connected. Both interfaces will be available. The change is recorded in the audit log.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Disconnecting…' : 'Disconnect cable'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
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
  if (cables.isPending) body = <p className="empty" role="status">Loading cables…</p>
  else if (cables.isError) body = <div className="empty" role="alert">{errorText(cables.error)} <Button variant="link" onClick={() => void cables.refetch()}>Try again</Button></div>
  else if (!rows.length) body = <p className="empty">No cables match your filters.</p>
  else body = <>
    <Table aria-label="Cable list">
      <TableHeader><TableRow>
        <TableHead>Label</TableHead><TableHead>End A</TableHead><TableHead>End B</TableHead><TableHead>Status</TableHead><TableHead>Site</TableHead><TableHead className="cell-action">Actions</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(c => <TableRow key={c.id}>
        <TableCell><strong>{c.label ?? 'Unlabeled'}</strong></TableCell>
        <TableCell><Link className="device-link" to={`/infrastructure/devices/${c.a.device_id}`}>{cableEndText(c.a)}</Link></TableCell>
        <TableCell><Link className="device-link" to={`/infrastructure/devices/${c.b.device_id}`}>{cableEndText(c.b)}</Link></TableCell>
        <TableCell><Status tone={c.status === 'connected' ? 'healthy' : 'unknown'}>{cableStatusLabel[c.status]}</Status></TableCell>
        <TableCell>{siteCode(c.site_id)}</TableCell>
        <TableCell className="cell-action nowrap">{writable(c) && <>
          <Button size="sm" variant="ghost" aria-label={`Edit cable ${c.label ?? cableEndText(c.a)}`} onClick={() => setDialog({ kind: 'edit', cable: c })}>Edit</Button>
          <Button size="sm" variant="ghost" aria-label={`Disconnect cable ${c.label ?? cableEndText(c.a)}`} onClick={() => setDialog({ kind: 'disconnect', cable: c })}>Disconnect</Button>
        </>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {cables.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void cables.fetchNextPage()} disabled={cables.isFetchingNextPage}>
      {cables.isFetchingNextPage ? 'Loading…' : 'Load more cables'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Connections</h1><p><span>Cables, endpoints, labels, and status.</span></p></div>
      {perm.can('inventory.write') && <Button onClick={() => setDialog({ kind: 'create' })}>Connect cable</Button>}
    </div>
    <Section title="All cables">
      <form className="filter-bar" aria-label="Filter cables" onSubmit={e => e.preventDefault()}>
        <SelectField label="Site" value={siteId} onChange={e => setSiteId(e.target.value)} placeholder="All sites" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Status" value={status} onChange={e => setStatus(e.target.value)} placeholder="All statuses" options={statusOptions} />
        {deviceId && <div className="field">
          <span className="field-label">Device</span>
          <span>{filterDevice.data?.name ?? 'Loading…'} <Button type="button" size="sm" variant="outline" onClick={() => setParams({})}>Clear device filter</Button></span>
        </div>}
      </form>
      {body}
    </Section>
    {dialog?.kind === 'create' && <CreateCableDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <EditCableDialog cable={dialog.cable} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'disconnect' && <DisconnectDialog cable={dialog.cable} onClose={() => setDialog(null)} />}
  </>
}
