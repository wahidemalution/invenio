import { useId, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type IpAddress } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorSection, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Fact, Facts } from '@/components/layout/Facts'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { InterfaceBinder, type BinderPick } from './InterfaceBinder'
import { AddressPreview } from './networkPreviews'
import type { FieldErrors } from './forms'
import { ipamStatusLabel, ipamStatusOptions, ipamStatusTone, validateAddress, type AddressFormValues } from './ipam'
import { fetchAll, orNone, usePermission, useSites } from './shared'
import { useVrfs } from './VlansPage'

/** Device name, with the interface when one is bound. */
export function boundText(a: Pick<IpAddress, 'device_name' | 'interface_name'>): string {
  return a.interface_name ? `${a.device_name}:${a.interface_name}` : a.device_name ?? ''
}

/** Rereads everything that shows or counts recorded addresses. */
export function refreshAddresses(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['addresses', 'available', 'prefix-util', 'prefixes', 'interfaces']) void client.invalidateQueries({ queryKey: [k] })
}

export function AddressDialog({ address, siteId, onSaved, onClose }: { address?: IpAddress; siteId?: string; onSaved?: () => void; onClose: () => void }) {
  const client = useQueryClient()
  const vrfs = useVrfs()
  const formId = useId()
  const [initial] = useState<AddressFormValues>(() => ({ vrf_id: address?.vrf_id ?? '', address: address?.address ?? '', status: address?.status ?? 'active', description: address?.description ?? '' }))
  const [form, setForm] = useState<AddressFormValues>(initial)
  const [interfaceId, setInterfaceId] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [pick, setPick] = useState<BinderPick>({ device: null, iface: null })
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
    onSuccess: () => { refreshAddresses(client); (onSaved ?? onClose)() },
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
  const vrfLabel = address ? address.vrf_name : form.vrf_id ? vrfs.data?.find(v => v.id === form.vrf_id)?.name ?? null : defaultVrf ? `${defaultVrf.name} (default)` : null
  // What the save would record: release, a newly chosen device, or the current binding unchanged.
  const picked = deviceId ? (pick.device ? (interfaceId && pick.iface ? `${pick.device} : ${pick.iface}` : `${pick.device}, no interface`) : '—') : null
  const binding = unbind ? 'Released from the device when saved'
    : picked ?? (address?.device_name ? `${address.device_name}${address.interface_name ? ` : ${address.interface_name}` : ''}` : 'Not assigned to a device')

  return <SplitEditor
    title={address ? `Edit address ${address.address}` : 'Add IP address'}
    description={address ? 'Address and VRF cannot be changed.' : 'The address must be within an existing prefix in the selected VRF.'}
    formId={formId} busy={save.isPending} dirty={changed({ ...initial, deviceId: '', interfaceId: '', unbind: false }, { ...form, deviceId, interfaceId, unbind })} onClose={onClose}
    submitLabel={address ? 'Save changes' : 'Create address'}
    footerNote="Nothing is saved until you select the button."
    preview={<AddressPreview address={form.address} vrf={vrfLabel} prefix={address?.prefix ?? null} status={form.status} description={form.description} binding={binding} editing={!!address} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Address">
        {address
          ? <Facts label="Fixed after creation"><Fact label="Address"><span className="mono">{address.address}</span></Fact><Fact label="VRF">{address.vrf_name}</Fact>
            <Fact label="Prefix"><span className="mono">{address.prefix}</span></Fact><Fact label="Used by">{address.device_name ? boundText(address) : 'Not assigned to a device'}</Fact></Facts>
          : <div className="field-row">
            <Field label="IP address" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} error={errors.address} autoFocus spellCheck={false} className="mono" hint="Without a prefix length, for example 192.0.2.10." />
            <SelectField label="VRF" value={form.vrf_id} onChange={e => setForm({ ...form, vrf_id: e.target.value })}
              placeholder={defaultVrf ? `${defaultVrf.name} (default)` : 'Default VRF'} options={(vrfs.data ?? []).filter(v => !v.is_default).map(v => ({ value: v.id, label: v.name }))} />
          </div>}
        <SelectField label="Status" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as AddressFormValues['status'] })} options={ipamStatusOptions} />
        <Field label="Description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} error={errors.description} maxLength={200} />
      </EditorSection>
      <EditorSection title="Device binding">
        {address?.device_id && <CheckField label="Release from device now" checked={unbind} onChange={e => { setUnbind(e.target.checked); setDeviceId(''); setInterfaceId('') }} />}
        {!unbind && <InterfaceBinder siteId={address?.site_id ?? siteId} interfaceId={interfaceId} onChange={setInterfaceId} onDeviceChange={setDeviceId} onPick={setPick} idPrefix="addr" />}
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

export function DeleteAddressDialog({ address, onDeleted, onClose }: { address: IpAddress; onDeleted?: () => void; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({ mutationFn: () => api.deleteAddress(address.id), onSuccess: () => { refreshAddresses(client); (onDeleted ?? onClose)() }, onError: err => setError(errorText(err)) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Delete address {address.address}</DialogTitle>
        <DialogDescription>The address is released from VRF {address.vrf_name} and becomes available again. This action is recorded in the audit log.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Deleting…' : 'Delete address'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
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
  if (list.isPending) body = <p className="empty" role="status">Loading addresses…</p>
  else if (list.isError) body = <div className="empty" role="alert">{errorText(list.error)} <Button variant="link" onClick={() => void list.refetch()}>Try again</Button></div>
  else if (!rows.length) body = <p className="empty">No addresses match your filters.</p>
  else body = <>
    <Table aria-label="IP address list">
      <TableHeader><TableRow>
        <TableHead>Address</TableHead><TableHead>VRF</TableHead><TableHead>Prefix</TableHead><TableHead>Status</TableHead><TableHead>Bound to</TableHead><TableHead>Site</TableHead><TableHead className="cell-action">Actions</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(a => <TableRow key={a.id}>
        <TableCell><strong className="mono">{a.address}</strong>{a.description && <small className="block muted">{a.description}</small>}</TableCell>
        <TableCell>{a.vrf_name}</TableCell>
        <TableCell className="mono">{a.prefix}</TableCell>
        <TableCell><Status tone={ipamStatusTone[a.status]}>{ipamStatusLabel[a.status]}</Status></TableCell>
        <TableCell>{a.device_id ? <Link className="device-link" to={`/infrastructure/devices/${a.device_id}`}>{boundText(a)}</Link> : orNone(null)}</TableCell>
        <TableCell>{a.site_code ?? 'Global'}</TableCell>
        <TableCell className="cell-action nowrap">{writable(a) && <>
          <Button size="sm" variant="ghost" aria-label={`Edit address ${a.address}`} onClick={() => setDialog({ kind: 'edit', address: a })}>Edit</Button>
          <Button size="sm" variant="ghost" aria-label={`Delete address ${a.address}`} onClick={() => setDialog({ kind: 'delete', address: a })}>Delete</Button>
        </>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {list.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
      {list.isFetchingNextPage ? 'Loading…' : 'Load more addresses'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>IP Addresses</h1><p><span>Address allocation and assignment to interfaces or BMCs.</span></p></div>
      {perm.can('inventory.write') && <Button onClick={() => setDialog({ kind: 'create' })}>Add IP address</Button>}
    </div>
    <Section title="All addresses">
      <form className="filter-bar" role="search" aria-label="Filter addresses" onSubmit={e => e.preventDefault()}>
        <Field label="Search address or description" type="search" value={text} onChange={e => setText(e.target.value)} maxLength={100} />
        <SelectField label="VRF" value={f.vrf_id} onChange={e => setF({ ...f, vrf_id: e.target.value, prefix_id: '' })} placeholder="All VRFs" options={(vrfs.data ?? []).map(v => ({ value: v.id, label: v.name }))} />
        <SelectField label="Prefix" value={f.prefix_id} onChange={e => setF({ ...f, prefix_id: e.target.value })} placeholder="All prefixes" options={(prefixes.data ?? []).map(p => ({ value: p.id, label: p.network }))} />
        <SelectField label="Site" value={f.site_id} onChange={e => setF({ ...f, site_id: e.target.value })} placeholder="All sites" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Status" value={f.status} onChange={e => setF({ ...f, status: e.target.value })} placeholder="All statuses" options={ipamStatusOptions} />
        {deviceId && <div className="field"><span className="field-label">Device</span>
          <span>{filterDevice.data?.name ?? 'Loading…'} <Button type="button" size="sm" variant="outline" onClick={() => setParams({})}>Clear device filter</Button></span></div>}
        <div className="filter-toggles">
          <CheckField label="Not assigned to a device" checked={f.unassigned} onChange={e => setF({ ...f, unassigned: e.target.checked })} />
        </div>
      </form>
      {body}
    </Section>
    {dialog?.kind === 'create' && <AddressDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <AddressDialog address={dialog.address} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete' && <DeleteAddressDialog address={dialog.address} onClose={() => setDialog(null)} />}
  </>
}
