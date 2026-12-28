import { Fragment, useId, useState, type FormEvent } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { api, type Prefix, type PrefixUtilization } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorSection, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Fact, Facts } from '@/components/layout/Facts'
import { Card } from '@/components/ui/card'
import { TableBody, TableCell, TableHead, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { InterfaceBinder, type BinderPick } from './InterfaceBinder'
import { AllocatePreview, PrefixPreview } from './networkPreviews'
import { formatBig, formatPercent, groupByVrf, ipamStatusLabel, ipamStatusOptions, ipamStatusTone, networkTypeLabel, networkTypes, validatePrefix, type PrefixFormValues } from './ipam'
import { PrefixAddresses } from './PrefixAddresses'
import type { FieldErrors } from './forms'
import { countText, ListPage, ListTable, ListToolbar, RowMenu } from './ListPage'
import { useDebounced } from './useDebounced'
import { fetchAll, QueryState, usePermission, useSites } from './shared'
import { useVrfs } from './VlansPage'

function Big({ value }: { value: string }) {
  const b = formatBig(value)
  return <>{b.exact}{b.compact && <small className="block muted">{b.compact}</small>}</>
}

/** Exact counts for one prefix. Loaded only when the user opens it, never for the whole list. */
export function UtilizationPanel({ data }: { data: PrefixUtilization }) {
  const rows: [string, string][] = [['Used', data.used], ['Reserved', data.reserved], ['Available', data.available], ['Usable', data.usable], ['Prefix size', data.size], ['Excluded', data.excluded]]
  return <div className="util-panel">
    <p className="util-lead"><strong>{formatPercent(data.used_percent)}</strong> occupied (used + reserved) of <Big value={data.usable} /> usable addresses.</p>
    <dl className="facts">
      {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><Big value={v} /></dd></div>)}
    </dl>
    {!data.leaf && <p className="field-hint">Parent prefix: its address space is represented by {data.child_count} {data.child_count === 1 ? 'child prefix' : 'child prefixes'} covering <Big value={data.child_covered} /> addresses. This count is not deducted again, and addresses are allocated from child prefixes.</p>}
  </div>
}

function UtilizationBar({ percent }: { percent: number | null }) {
  if (percent === null) return <span className="muted">—</span>
  return <span className="usage-bar rack-meter" aria-hidden="true"><i className="used" style={{ width: `${Math.min(100, percent)}%` }} /></span>
}

function Utilization({ prefix }: { prefix: Prefix }) {
  const u = useQuery({ queryKey: ['prefix-util', prefix.id], queryFn: () => api.utilization(prefix.id) })
  return <QueryState query={u} what="utilization" isEmpty={!u.data} emptyText="No utilization data.">
    {u.data && <><UtilizationBar percent={u.data.used_percent} /><UtilizationPanel data={u.data} /></>}
  </QueryState>
}

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['prefixes', 'prefix-util', 'addresses', 'vrfs']) void client.invalidateQueries({ queryKey: [k] })
}

export function PrefixDialog({ prefix, onClose }: { prefix?: Prefix; onClose: () => void }) {
  const client = useQueryClient()
  const perm = usePermission()
  const vrfs = useVrfs()
  const sites = useSites()
  const formId = useId()
  const defaultVrf = vrfs.data?.find(v => v.is_default)
  const [initial] = useState<PrefixFormValues>(() => ({
    vrf_id: prefix?.vrf_id ?? '', network: prefix?.network ?? '', site_id: prefix?.site_id ?? '',
    status: prefix?.status ?? 'active', role: prefix?.role ?? '', description: prefix?.description ?? ''
  }))
  const [form, setForm] = useState<PrefixFormValues>(initial)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => prefix
      ? api.updatePrefix(prefix.id, { row_version: prefix.row_version, status: v.status, role: v.role, description: v.description })
      : api.createPrefix({ vrf_id: v.vrf_id, network: v.network, site_id: v.site_id, status: v.status, role: v.role, description: v.description }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validatePrefix(form, prefix ? 'edit' : 'create')
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const siteOptions = (sites.data ?? []).filter(s => perm.can('inventory.write', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const vrfLabel = prefix ? prefix.vrf_name : form.vrf_id ? vrfs.data?.find(v => v.id === form.vrf_id)?.name ?? null : defaultVrf ? `${defaultVrf.name} (default)` : null
  const site = sites.data?.find(s => s.id === form.site_id)
  const siteLabel = prefix ? prefix.site_code ?? 'Global' : site ? `${site.code} · ${site.name}` : perm.global('inventory.write') ? 'Global' : null
  // Edit only: utilization the page already loaded when the row was opened. Never fetched here.
  const utilization = prefix ? client.getQueryData<PrefixUtilization>(['prefix-util', prefix.id]) : undefined
  const extraOpen = !!(errors.description || initial.description)

  return <SplitEditor
    title={prefix ? `Edit prefix ${prefix.network}` : 'Add prefix'}
    description={prefix ? 'Prefix, VRF, and site cannot be changed after creation. Delete and recreate the prefix if they are incorrect.' : 'The parent prefix is selected automatically from the smallest containing prefix in the same VRF.'}
    formId={formId} busy={save.isPending} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={prefix ? 'Save changes' : 'Create prefix'}
    footerNote="Nothing is saved until you select the button."
    preview={<PrefixPreview network={form.network} vrf={vrfLabel} site={siteLabel} status={form.status} role={form.role} description={form.description}
      editing={!!prefix} addressCount={prefix?.address_count} utilization={utilization} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Network">
        {prefix
          ? <Facts label="Fixed after creation"><Fact label="Prefix"><span className="mono">{prefix.network}</span></Fact><Fact label="VRF">{prefix.vrf_name}</Fact><Fact label="Site">{prefix.site_code ?? 'Global'}</Fact></Facts>
          : <>
            <Field label="Prefix (CIDR)" value={form.network} onChange={e => setForm({ ...form, network: e.target.value })} error={errors.network} autoFocus spellCheck={false} className="mono"
              hint="Example: 192.0.2.0/24 or 2001:db8::/32." />
            <div className="field-row">
              <SelectField label="VRF" value={form.vrf_id} onChange={e => setForm({ ...form, vrf_id: e.target.value })}
                placeholder={defaultVrf ? `${defaultVrf.name} (default)` : 'Default VRF'} options={(vrfs.data ?? []).filter(v => !v.is_default).map(v => ({ value: v.id, label: v.name }))} />
              <SelectField label="Site" value={form.site_id} onChange={e => setForm({ ...form, site_id: e.target.value })}
                placeholder={perm.global('inventory.write') ? 'Global (no site)' : 'Select a site'} options={siteOptions} />
            </div>
          </>}
      </EditorSection>
      <EditorSection title="Use">
        <div className="field-row">
          <SelectField label="Status" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as PrefixFormValues['status'] })} options={ipamStatusOptions} />
          <SelectField label="Network type" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} error={errors.role} placeholder="Not specified"
            options={networkTypes.some(t => t.value === form.role) || !form.role ? networkTypes : [...networkTypes, { value: form.role, label: form.role }]} />
        </div>
      </EditorSection>
      <EditorSection title="Description" optional open={extraOpen}>
        <Field label="Description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} error={errors.description} maxLength={200} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

function DeletePrefixDialog({ prefix, onClose }: { prefix: Prefix; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({ mutationFn: () => api.deletePrefix(prefix.id), onSuccess: () => { refresh(client); onClose() }, onError: err => setError(errorText(err)) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Delete prefix {prefix.network}</DialogTitle>
        <DialogDescription>A prefix can be deleted only if it has no child prefixes or addresses. This action is audited and cannot be undone.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Deleting…' : 'Delete prefix'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>
}

export function AllocateDialog({ prefix, onClose }: { prefix: Prefix; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [description, setDescription] = useState('')
  const [interfaceId, setInterfaceId] = useState('')
  const [pick, setPick] = useState<BinderPick>({ device: null, iface: null })
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const alloc = useMutation({
    mutationFn: () => api.allocate(prefix.id, { status: 'active', description: description.trim() === '' ? null : description.trim(), interface_id: interfaceId || null }),
    onSuccess: a => { setResult(a.address); refresh(client) },
    onError: err => setError(errorText(err))
  })
  const title = `Allocate an address from ${prefix.network}`
  // The address is shown only once the server has assigned it; the request is gone, so a plain dialog closes at once.
  if (result) return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>Allocates the lowest available usable address. Does not change DNS, DHCP, or routing.</DialogDescription>
      </DialogHeader>
      <p className="form-success" role="status">Address allocated: <strong className="mono">{result}</strong></p>
      <div className="form-actions"><Button onClick={onClose}>Close</Button></div>
    </DialogContent>
  </Dialog>
  return <SplitEditor
    title={title}
    description="Allocates the lowest available usable address. Does not change DNS, DHCP, or routing."
    formId={formId} busy={alloc.isPending} busyLabel="Allocating…" dirty={description !== '' || pick.device !== null || interfaceId !== ''} onClose={onClose}
    submitLabel="Allocate address"
    footerNote="The address is assigned when you select the button."
    preview={<AllocatePreview network={prefix.network} vrf={prefix.vrf_name} site={prefix.site_code ?? 'Global'} device={pick.device} iface={interfaceId ? pick.iface : null} description={description} />}>
    <form id={formId} noValidate onSubmit={e => { e.preventDefault(); setError(''); alloc.mutate() }}>
      <EditorSection title="Address">
        <Field label="Description" value={description} onChange={e => setDescription(e.target.value)} maxLength={200} autoFocus />
      </EditorSection>
      <EditorSection title="Interface binding">
        <InterfaceBinder siteId={prefix.site_id ?? undefined} interfaceId={interfaceId} onChange={setInterfaceId} onPick={setPick} idPrefix="alloc" />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

type Dlg = { kind: 'create' } | { kind: 'edit' | 'delete' | 'allocate'; prefix: Prefix }

const INDENT = 16
const MAX_INDENT_LEVELS = 6

export function PrefixesPage() {
  const perm = usePermission()
  const sites = useSites()
  const vrfs = useVrfs()
  const [vrfId, setVrfId] = useState('')
  const [family, setFamily] = useState('')
  const [status, setStatus] = useState('')
  const [text, setText] = useState('')
  const [contains, setContains] = useState('')
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const ids = useId()
  const q = useDebounced(text.trim()), ip = useDebounced(contains.trim())
  const filters = { vrf_id: vrfId || undefined, family: family || undefined, status: status || undefined, q: q || undefined, contains: ip || undefined }
  const list = useQuery({ queryKey: ['prefixes', filters], queryFn: () => fetchAll(c => api.prefixes(filters, c)), placeholderData: keepPreviousData })
  const items = list.data ?? []
  const groups = groupByVrf(items, vrfs.data?.find(v => v.is_default)?.id)
  const writable = (p: Prefix) => p.site_id ? perm.can('inventory.write', p.site_id) : perm.global('inventory.write')
  const writes = items.some(writable)
  const filtered = !!(vrfId || family || status || text.trim() || contains.trim() || q || ip)
  const clear = () => { setVrfId(''); setFamily(''); setStatus(''); setText(''); setContains('') }
  const columns = [{ label: 'Prefix' }, { label: 'Site' }, { label: 'Type' }, { label: 'Status' }, { label: 'Addresses' }, ...(writes ? [{ label: 'Actions', className: 'cell-action' }] : [])]
  const count = (n: number) => countText(n, n, 'prefix', 'prefixes')

  return <ListPage dialogOpen={dialog !== null}>
    <div className="page-header">
      <div><h1>IP Networks</h1><p>Manage prefixes and assigned IP addresses.</p></div>
      {perm.can('inventory.write') && <Button onClick={() => setDialog({ kind: 'create' })}>Add prefix</Button>}
    </div>
    <Card className="section">
      <ListToolbar label="Search and filter prefixes" filtered={filtered} onClear={clear} count={list.isSuccess && !(list.isPlaceholderData && !items.length) ? count(items.length) : ''}>
        <Field label="Search prefix or description" placeholder="Search prefix or description" type="search" value={text} onChange={e => setText(e.target.value)} maxLength={100} />
        <Field label="Contains IP address" value={contains} onChange={e => setContains(e.target.value)} spellCheck={false} className="mono" placeholder="Contains IP address" />
        <SelectField label="VRF" value={vrfId} onChange={e => setVrfId(e.target.value)} placeholder="All VRFs" options={(vrfs.data ?? []).map(v => ({ value: v.id, label: v.name }))} />
        <SelectField label="IP family" value={family} onChange={e => setFamily(e.target.value)} placeholder="IPv4 and IPv6" options={[{ value: '4', label: 'IPv4' }, { value: '6', label: 'IPv6' }]} />
        <SelectField label="Status" value={status} onChange={e => setStatus(e.target.value)} placeholder="All statuses" options={ipamStatusOptions} />
      </ListToolbar>
      <ListTable label="Prefixes" what="prefixes" className="prefixes-table" columns={columns} query={list} busy={list.isPlaceholderData} isEmpty={!items.length} filtered={filtered} onClear={clear}
        emptyText="No prefixes yet." noMatchText="No prefixes match your filters.">
        {groups.map(g => <TableBody key={g.vrfId} aria-labelledby={`${ids}${g.vrfId}`}>
          <TableRow className="group-row"><TableHead scope="rowgroup" colSpan={columns.length}><span id={`${ids}${g.vrfId}`}>VRF: {g.vrfName}</span><small>{count(g.rows.length)}</small></TableHead></TableRow>
          {g.rows.map(({ prefix: p, depth }) => <Fragment key={p.id}>
            <TableRow>
              <TableCell className="wrap"><div className="tree-cell identity" style={{ paddingLeft: `${Math.min(depth, MAX_INDENT_LEVELS) * INDENT}px` }} data-depth={depth}>
                <strong className="mono">{p.network}</strong>{p.description && <small>{p.description}</small>}</div></TableCell>
              <TableCell>{p.site_code ?? 'Global'}</TableCell>
              <TableCell>{networkTypeLabel(p.role)}</TableCell>
              <TableCell><Status tone={ipamStatusTone[p.status]}>{ipamStatusLabel[p.status]}</Status></TableCell>
              <TableCell><div className="address-cell"><strong>{p.address_count}</strong>
                <Button size="sm" variant="link" aria-expanded={open === p.id} aria-label={`View IPs ${p.network}`} onClick={() => setOpen(open === p.id ? null : p.id)}>View IPs<ChevronRight /></Button></div></TableCell>
              {writes && <TableCell className="cell-action">{writable(p) && <div className="list-actions">
                {p.child_count === 0 && p.status === 'active' && <Button size="sm" variant="outline" aria-label={`Allocate an address from ${p.network}`} onClick={() => setDialog({ kind: 'allocate', prefix: p })}>Allocate address</Button>}
                <RowMenu of={p.network} onEdit={() => setDialog({ kind: 'edit', prefix: p })} onDelete={() => setDialog({ kind: 'delete', prefix: p })} />
              </div>}</TableCell>}
            </TableRow>
            {open === p.id && <TableRow className="nested-row"><TableCell colSpan={columns.length} className="wrap"><Utilization prefix={p} /><PrefixAddresses prefix={p} writable={writable(p)} /></TableCell></TableRow>}
          </Fragment>)}
        </TableBody>)}
      </ListTable>
    </Card>
    {sites.isError && <p className="form-error" role="alert">{errorText(sites.error)}</p>}
    {dialog?.kind === 'create' && <PrefixDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <PrefixDialog prefix={dialog.prefix} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete' && <DeletePrefixDialog prefix={dialog.prefix} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'allocate' && <AllocateDialog prefix={dialog.prefix} onClose={() => setDialog(null)} />}
  </ListPage>
}
