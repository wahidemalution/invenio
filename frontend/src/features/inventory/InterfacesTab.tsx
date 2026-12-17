import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Device, type Interface } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { cableStatusLabel, formatSpeed, interfaceKindLabel, peerText, validateInterface, type InterfaceFormValues } from './cables'
import { wholeNumber, type FieldErrors } from './forms'
import { fetchAll, NONE, orNone, QueryState } from './shared'
import { ipamStatusLabel, ipamStatusTone, membershipOf, membershipPayload, validateMembership, vlanText, type VlanMembership } from './ipam'

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['interfaces', 'cables', 'device-types', 'addresses', 'vlans']) void client.invalidateQueries({ queryKey: [k] })
}

function InterfaceDialog({ device, item, onClose }: { device: Device; item?: Interface; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState<InterfaceFormValues>(() => ({
    name: item?.name ?? '', kind: item?.kind ?? 'rj45', speed_mbps: item?.speed_mbps?.toString() ?? '',
    mac_address: item?.mac_address ?? '', description: item?.description ?? '', enabled: item?.enabled ?? true
  }))
  const [form, setForm] = useState<InterfaceFormValues>(initial)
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
  const speed = wholeNumber(form.speed_mbps)
  const name = form.name.trim()
  const extraOpen = !!(errors.description || initial.mac_address || initial.description)

  return <SplitEditor
    title={item ? `Edit interface ${item.name}` : `Add interface to ${device.name}`}
    description="Enabled reflects the operator's intent. Observed operational status is not recorded."
    formId={formId} busy={save.isPending} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={item ? 'Save changes' : 'Add interface'}
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview state={item ? 'Proposed changes, not saved' : 'Draft, not saved'}>
      <PreviewCard title={name || <span className="preview-empty">Unnamed interface</span>} subtitle={`${device.name} › ${name || 'new interface'}`}>
        <Facts label="Interface preview">
          <Fact label="Device">{device.name}</Fact>
          <Fact label="Type">{interfaceKindLabel[form.kind] ?? form.kind}</Fact>
          <Fact label="Speed">{speed === null || Number.isNaN(speed) || speed < 1 ? NONE : formatSpeed(speed)}</Fact>
          <Fact label="MAC address"><span className="mono">{form.mac_address.trim() || NONE}</span></Fact>
          <Fact label="Admin state">{form.enabled ? 'Enabled' : 'Disabled'}<small className="block muted">Operator intent</small></Fact>
          <Fact label="Link state">Not recorded</Fact>
          {item && <Fact label="Cable">{item.cable ? (peerText(item) ?? 'Cable without a readable peer') : NONE}</Fact>}
          <Fact label="Description" wide>{form.description.trim() || NONE}</Fact>
        </Facts>
      </PreviewCard>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Interface">
        <Field label="Interface name" value={form.name} onChange={set('name')} error={errors.name} maxLength={64} autoFocus spellCheck={false} />
        <div className="field-row">
          <SelectField label="Type" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}
            options={Object.entries(interfaceKindLabel).map(([value, label]) => ({ value, label }))} />
          <Field label="Speed (Mbps)" inputMode="numeric" value={form.speed_mbps} onChange={set('speed_mbps')} error={errors.speed_mbps} />
        </div>
        <CheckField label="Enabled" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} />
      </EditorSection>
      <EditorSection title="Additional information" description="MAC address and description." optional open={extraOpen}>
        <Field label="MAC address" value={form.mac_address} onChange={set('mac_address')} spellCheck={false} className="mono"
          hint="Optional. Format aa:bb:cc:dd:ee:ff; the server normalizes case and separators." />
        <Field label="Description" value={form.description} onChange={set('description')} error={errors.description} maxLength={200} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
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
        <DialogTitle>Delete interface {item.name}</DialogTitle>
        <DialogDescription>The interface is removed from the device. This action cannot be undone.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Deleting…' : 'Delete interface'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>
}

/** Membership as sorted pairs, so ticking a VLAN off and on again does not count as a change. */
const membershipKey = (m: VlanMembership) => Object.entries(m).sort(([a], [b]) => a.localeCompare(b))

/** Replaces the VLAN membership of one interface. Only global VLANs and VLANs of the device's site are offered. */
function VlanDialog({ device, item, onClose }: { device: Device; item: Interface; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const all = useQuery({ queryKey: ['vlans', 'all'], queryFn: () => fetchAll(c => api.allVlans(c)) })
  const [initial] = useState<VlanMembership>(() => membershipOf(item.vlans))
  const [member, setMember] = useState<VlanMembership>(initial)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => api.setInterfaceVlans(item.id, membershipPayload(member)),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  const usable = (all.data ?? []).filter(v => v.site_id === null || v.site_id === device.site_id)
  const problem = validateMembership(member)
  const toggle = (id: string, on: boolean) => setMember(prev => { const n = { ...prev }; if (on) n[id] = 'tagged'; else delete n[id]; return n })
  // Selected VLANs for the preview, described from the loaded list or, before it loads, from the interface itself.
  const selected = Object.entries(member).map(([id, mode]) => {
    const v = all.data?.find(x => x.id === id) ?? item.vlans.find(x => x.vlan_id === id)
    return { id, mode, vid: v?.vid ?? null, name: v?.name ?? null }
  }).sort((a, b) => (a.vid ?? 0) - (b.vid ?? 0))
  const untagged = selected.filter(s => s.mode === 'untagged')
  const describe = (s: { vid: number | null; name: string | null }) => s.vid === null ? NONE : `VLAN ${s.vid}${s.name ? ` ${s.name}` : ''}`

  return <SplitEditor
    title={`VLANs for interface ${item.name}`}
    description="Select assigned VLANs. At most one may be untagged. This list replaces the current membership."
    formId={formId} busy={save.isPending} canSubmit={!problem && !all.isPending}
    dirty={changed(membershipKey(initial), membershipKey(member))} onClose={onClose}
    submitLabel="Save VLANs"
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview state="Proposed membership, not saved">
      <PreviewCard title={item.name} subtitle={`${device.name} › ${item.name}`}>
        <Facts label="VLAN membership preview">
          <Fact label="Selected VLANs">{selected.length}</Fact>
          <Fact label="Untagged">{untagged.length ? untagged.map(describe).join(', ') : 'None'}</Fact>
          <Fact label="Membership" wide>{selected.length
            ? <ul className="plain-list" aria-label="Selected VLANs">{selected.map(s => <li key={s.id}><span>{describe(s)} · {s.mode === 'untagged' ? 'Untagged' : 'Tagged'}</span></li>)}</ul>
            : 'No VLANs. Saving removes every VLAN from this interface.'}</Fact>
        </Facts>
      </PreviewCard>
    </EditorPreview>}>
    <form id={formId} noValidate onSubmit={e => { e.preventDefault(); setError(''); if (!problem) save.mutate() }}>
      <EditorSection title="Available VLANs" description="Global VLANs and VLANs of this device's site.">
        <QueryState query={all} what="VLANs" isEmpty={!usable.length} emptyText="No VLANs for this site yet. Create one on the VLANs & VRFs page.">
          <ul className="vlan-pick" aria-label="Available VLANs">{usable.map(v => <li key={v.id}>
            <CheckField label={`VLAN ${v.vid} ${v.name} (${v.site_code ?? 'Global'})`} checked={v.id in member} onChange={e => toggle(v.id, e.target.checked)} />
            {v.id in member && <SelectField label={`VLAN ${v.vid} mode`} value={member[v.id]} onChange={e => setMember({ ...member, [v.id]: e.target.value as 'tagged' | 'untagged' })}
              options={[{ value: 'tagged', label: 'Tagged' }, { value: 'untagged', label: 'Untagged' }]} />}
          </li>)}</ul>
        </QueryState>
        {problem && <p className="field-error" role="alert">{problem}</p>}
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

/** Interfaces of one device. `writable` is false for read-only users and archived devices. */
export function InterfacesTab({ device, writable }: { device: Device; writable: boolean }) {
  const client = useQueryClient()
  const list = useQuery({ queryKey: ['interfaces', device.id], queryFn: () => api.interfaces(device.id) })
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'edit' | 'delete' | 'vlan'; item: Interface } | null>(null)
  const [search, setSearch] = useState('')
  const [state, setState] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const apply = useMutation({
    mutationFn: () => api.applyTemplates(device.id),
    onSuccess: r => {
      setError('')
      setNotice(r.created === 0 ? 'All template interfaces already exist. Nothing was added.' : `${r.created} ${r.created === 1 ? 'interface' : 'interfaces'} created from the device type template.`)
      refresh(client)
    },
    onError: err => { setNotice(''); setError(errorText(err)) }
  })
  const all = list.data?.items ?? []
  const term = search.trim().toLowerCase()
  const rows = all.filter(i => (!state || (state === 'on') === i.enabled)
    && [i.name, i.mac_address, i.description, interfaceKindLabel[i.kind], ...i.addresses.map(a => a.address), ...i.vlans.map(vlanText), i.cable ? peerText(i) : ''].filter(Boolean).join(' ').toLowerCase().includes(term))
  const actions = writable && <>
    <Button size="sm" variant="outline" disabled={apply.isPending} onClick={() => { setNotice(''); apply.mutate() }}>{apply.isPending ? 'Applying…' : 'Apply type templates'}</Button>
    <Button size="sm" onClick={() => setDialog({ kind: 'add' })}>Add interface</Button>
  </>
  return <Section title="Interfaces" detail="Ports and cables recorded in inventory. Enabled here is not the link status read from the device.">
    <div className="section-toolbar">
      <span>{list.isSuccess && `${all.length} ${all.length === 1 ? 'interface' : 'interfaces'} recorded`}</span>
      <span className="toolbar-actions">
        <Button size="sm" variant="outline" asChild><Link to={`/ipam/addresses?device_id=${device.id}`}>View IP addresses</Link></Button>
        {all.length > 0 && actions}
      </span>
    </div>
    {notice && <p className="form-success" role="status">{notice}</p>}
    {error && <div className="section-body"><FormError>{error}</FormError></div>}
    {list.isSuccess && all.length === 0 && <div className="empty empty-actions">
      <p>{writable ? 'This device has no interfaces yet. Add one, or apply the type templates.' : 'This device has no interfaces yet.'}</p>
      {actions && <div className="form-actions">{actions}</div>}
    </div>}
    {all.length > 0 && <form className="rack-tools panel-tools" role="search" aria-label="Filter interfaces" onSubmit={e => e.preventDefault()}>
      <Field label="Search interfaces" type="search" placeholder="Name, MAC, IP, VLAN, or peer device" value={search} maxLength={100} onChange={e => setSearch(e.target.value)} />
      <SelectField label="Status" value={state} onChange={e => setState(e.target.value)} placeholder="All statuses" options={[{ value: 'on', label: 'Enabled' }, { value: 'off', label: 'Disabled' }]} />
    </form>}
    {(!list.isSuccess || all.length > 0) && <QueryState query={list} what="interfaces" isEmpty={rows.length === 0} emptyText="No interfaces match your search or filters.">
      <Table aria-label="Device interfaces">
        <TableHeader><TableRow>
          <TableHead>Name</TableHead><TableHead>Type</TableHead><TableHead>Speed</TableHead><TableHead>MAC</TableHead><TableHead>Status</TableHead>
          <TableHead>Description</TableHead><TableHead>IP addresses</TableHead><TableHead>VLAN</TableHead><TableHead>Cable</TableHead>{writable && <TableHead className="cell-action">Actions</TableHead>}
        </TableRow></TableHeader>
        <TableBody>{rows.map(i => {
          const peer = i.cable?.peer
          return <TableRow key={i.id}>
            <TableCell><strong>{i.name}</strong></TableCell>
            <TableCell>{interfaceKindLabel[i.kind] ?? i.kind}</TableCell>
            <TableCell className="nowrap">{formatSpeed(i.speed_mbps)}</TableCell>
            <TableCell className="mono">{orNone(i.mac_address)}</TableCell>
            <TableCell><Status tone={i.enabled ? 'healthy' : 'unknown'}>{i.enabled ? 'Enabled' : 'Disabled'}</Status></TableCell>
            <TableCell className="wrap">{orNone(i.description)}</TableCell>
            <TableCell className="wrap">{i.addresses.length ? <ul className="plain-list">{i.addresses.map(a => <li key={a.id}>
              <span className="mono">{a.address}</span><small className="block muted">{a.prefix} · {a.vrf_name} · <Status tone={ipamStatusTone[a.status]}>{ipamStatusLabel[a.status]}</Status></small></li>)}</ul> : orNone(null)}</TableCell>
            <TableCell className="wrap">{i.vlans.length ? <ul className="plain-list">{i.vlans.map(v => <li key={v.vlan_id}>{vlanText(v)}</li>)}</ul> : orNone(null)}</TableCell>
            <TableCell className="wrap">{i.cable
              ? <>{peer ? <Link className="device-link" to={`/infrastructure/devices/${peer.device_id}`}>{peerText(i)}</Link> : 'Cable without a readable peer'}
                <small className="block muted">{i.cable.label ?? 'Unlabeled'} · {cableStatusLabel[i.cable.status]}</small></>
              : orNone(null)}</TableCell>
            {writable && <TableCell className="cell-action nowrap">
              <Button size="sm" variant="ghost" aria-label={`Edit interface ${i.name}`} onClick={() => setDialog({ kind: 'edit', item: i })}>Edit</Button>
              <Button size="sm" variant="ghost" aria-label={`Edit VLANs for interface ${i.name}`} onClick={() => setDialog({ kind: 'vlan', item: i })}>VLAN</Button>
              <Button size="sm" variant="ghost" aria-label={`Delete interface ${i.name}`} disabled={i.cable !== null}
                title={i.cable ? 'Disconnect cable first' : undefined} onClick={() => setDialog({ kind: 'delete', item: i })}>Delete</Button>
            </TableCell>}
          </TableRow>
        })}</TableBody>
      </Table>
    </QueryState>}
    {dialog?.kind === 'add' && <InterfaceDialog device={device} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <InterfaceDialog device={device} item={dialog.item} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'vlan' && <VlanDialog device={device} item={dialog.item} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete' && <DeleteDialog item={dialog.item} onClose={() => setDialog(null)} />}
  </Section>
}
