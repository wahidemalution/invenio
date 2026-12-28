import { useId, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Vlan, type Vrf } from '@/api/client'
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
import type { FieldErrors } from './forms'
import { validateVlan, validateVrf } from './ipam'
import { VlanPreview, VrfPreview } from './networkPreviews'
import { orNone, QueryState, usePermission, useSites } from './shared'

export const useVrfs = () => useQuery<Vrf[]>({ queryKey: ['vrfs'], queryFn: async () => (await api.vrfs()).items })

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['vrfs', 'vlans', 'prefixes']) void client.invalidateQueries({ queryKey: [k] })
}

export function VrfDialog({ vrf, onClose }: { vrf?: Vrf; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({ name: vrf?.name ?? '', description: vrf?.description ?? '' }))
  const [name, setName] = useState(initial.name)
  const [description, setDescription] = useState(initial.description)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: { name: string; description: string | null }) => vrf ? api.updateVrf(vrf.id, { row_version: vrf.row_version, ...v }) : api.createVrf(v),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    const r = validateVrf({ name, description })
    setErrors(r.ok ? {} : r.errors)
    if (r.ok) save.mutate(r.value)
  }
  return <SplitEditor
    title={vrf ? `Edit VRF ${vrf.name}` : 'Add VRF'}
    description="VRFs separate address spaces. Names must be unique."
    formId={formId} busy={save.isPending} dirty={changed(initial, { name, description })} onClose={onClose}
    submitLabel={vrf ? 'Save changes' : 'Create VRF'}
    footerNote="Nothing is saved until you select the button."
    preview={<VrfPreview name={name} description={description} isDefault={vrf?.is_default} prefixCount={vrf?.prefix_count} editing={!!vrf} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Identity">
        <Field label="VRF name" value={name} onChange={e => setName(e.target.value)} error={errors.name} maxLength={64} autoFocus />
        <Field label="Description" value={description} onChange={e => setDescription(e.target.value)} error={errors.description} maxLength={200} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

function ConfirmDelete({ title, text, label, run, onClose }: { title: string; text: string; label: string; run: () => Promise<void>; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({ mutationFn: run, onSuccess: () => { refresh(client); onClose() }, onError: err => setError(errorText(err)) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{text}</DialogDescription></DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Deleting…' : label}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>
}

export function VlanDialog({ vlan, onClose }: { vlan?: Vlan; onClose: () => void }) {
  const client = useQueryClient()
  const perm = usePermission()
  const sites = useSites()
  const formId = useId()
  const [initial] = useState(() => ({ site_id: vlan?.site_id ?? '', vid: vlan ? String(vlan.vid) : '', name: vlan?.name ?? '', description: vlan?.description ?? '' }))
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: { vid: number; name: string; description: string | null }) => vlan
      ? api.updateVlan(vlan.id, { row_version: vlan.row_version, name: v.name, description: v.description })
      : api.createVlan({ site_id: form.site_id || null, vid: v.vid, name: v.name, description: v.description }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    const r = validateVlan(form, vlan ? 'edit' : 'create')
    setErrors(r.ok ? {} : r.errors)
    if (r.ok) save.mutate(r.value)
  }
  const siteOptions = (sites.data ?? []).filter(s => perm.can('inventory.write', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const site = sites.data?.find(s => s.id === form.site_id)
  const scope = vlan ? vlan.site_code ?? 'Global' : site ? `${site.code} · ${site.name}` : perm.global('inventory.write') ? 'Global (all sites)' : null
  return <SplitEditor
    title={vlan ? `Edit VLAN ${vlan.vid}` : 'Add VLAN'}
    description={vlan ? 'VLAN ID and site cannot be changed.' : 'VLAN IDs are unique within a site and among global VLANs.'}
    formId={formId} busy={save.isPending} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={vlan ? 'Save changes' : 'Create VLAN'}
    footerNote="Nothing is saved until you select the button."
    preview={<VlanPreview vid={form.vid} name={form.name} scope={scope} description={form.description} interfaceCount={vlan?.interface_count} editing={!!vlan} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Identity">
        {!vlan && <div className="field-row">
          <SelectField label="Site" value={form.site_id} onChange={e => setForm({ ...form, site_id: e.target.value })}
            placeholder={perm.global('inventory.write') ? 'Global (all sites)' : 'Select a site'} options={siteOptions} />
          <Field label="VLAN ID" inputMode="numeric" value={form.vid} onChange={e => setForm({ ...form, vid: e.target.value })} error={errors.vid} autoFocus hint="1 to 4094." />
        </div>}
        <Field label="VLAN name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} error={errors.name} maxLength={64} autoFocus={!!vlan} />
        <Field label="Description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} error={errors.description} maxLength={200} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

type Dlg = { k: 'vrf'; vrf?: Vrf } | { k: 'vrf-del'; vrf: Vrf } | { k: 'vlan'; vlan?: Vlan } | { k: 'vlan-del'; vlan: Vlan }

export function VlansPage() {
  const perm = usePermission()
  const vrfs = useVrfs()
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const vlans = useInfiniteQuery({
    queryKey: ['vlans', 'page'],
    queryFn: ({ pageParam }) => api.vlans(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const vlanRows = vlans.data?.pages.flatMap(p => p.items) ?? []
  const globalWrite = perm.global('inventory.write')
  const vlanWritable = (v: Vlan) => v.site_id ? perm.can('inventory.write', v.site_id) : globalWrite

  return <>
    <div className="page-header">
      <div><h1>VLANs &amp; VRFs</h1><p><span>VLANs per site, and VRFs including the global VRF.</span></p></div>
    </div>
    <div className="stack">
      <Section title="VRF" detail="Separate address spaces. The default VRF always exists and cannot be deleted.">
        {globalWrite && <div className="section-toolbar"><span className="toolbar-actions"><Button size="sm" onClick={() => setDialog({ k: 'vrf' })}>Add VRF</Button></span></div>}
        <QueryState query={vrfs} what="VRFs" isEmpty={!vrfs.data?.length} emptyText="No VRFs yet.">
          <Table aria-label="VRF list">
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Description</TableHead><TableHead>Prefix</TableHead>{globalWrite && <TableHead className="cell-action">Actions</TableHead>}</TableRow></TableHeader>
            <TableBody>{(vrfs.data ?? []).map(v => <TableRow key={v.id}>
              <TableCell><strong>{v.name}</strong> {v.is_default && <Status tone="healthy">Default</Status>}</TableCell>
              <TableCell className="wrap">{orNone(v.description)}</TableCell>
              <TableCell>{v.prefix_count}</TableCell>
              {globalWrite && <TableCell className="cell-action nowrap">
                <Button size="sm" variant="ghost" aria-label={`Edit VRF ${v.name}`} onClick={() => setDialog({ k: 'vrf', vrf: v })}>Edit</Button>
                <Button size="sm" variant="ghost" aria-label={`Delete VRF ${v.name}`} disabled={v.is_default} title={v.is_default ? 'The default VRF cannot be deleted' : undefined}
                  onClick={() => setDialog({ k: 'vrf-del', vrf: v })}>Delete</Button>
              </TableCell>}
            </TableRow>)}</TableBody>
          </Table>
        </QueryState>
      </Section>
      <Section title="VLAN" detail="VLANs per site, and global VLANs that apply to every site.">
        {perm.can('inventory.write') && <div className="section-toolbar"><span className="toolbar-actions"><Button size="sm" onClick={() => setDialog({ k: 'vlan' })}>Add VLAN</Button></span></div>}
        <QueryState query={vlans} what="VLANs" isEmpty={!vlanRows.length} emptyText="No VLANs in your scope yet.">
          <Table aria-label="VLAN list">
            <TableHeader><TableRow><TableHead>VID</TableHead><TableHead>Name</TableHead><TableHead>Site</TableHead><TableHead>Interfaces</TableHead><TableHead>Description</TableHead><TableHead className="cell-action">Actions</TableHead></TableRow></TableHeader>
            <TableBody>{vlanRows.map(v => <TableRow key={v.id}>
              <TableCell className="mono">{v.vid}</TableCell>
              <TableCell><strong>{v.name}</strong></TableCell>
              <TableCell>{v.site_code ?? 'Global'}</TableCell>
              <TableCell>{v.interface_count}</TableCell>
              <TableCell className="wrap">{orNone(v.description)}</TableCell>
              <TableCell className="cell-action nowrap">{vlanWritable(v) && <>
                <Button size="sm" variant="ghost" aria-label={`Edit VLAN ${v.vid}`} onClick={() => setDialog({ k: 'vlan', vlan: v })}>Edit</Button>
                <Button size="sm" variant="ghost" aria-label={`Delete VLAN ${v.vid}`} onClick={() => setDialog({ k: 'vlan-del', vlan: v })}>Delete</Button>
              </>}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
          {vlans.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void vlans.fetchNextPage()} disabled={vlans.isFetchingNextPage}>
            {vlans.isFetchingNextPage ? 'Loading…' : 'Load more VLANs'}</Button></div>}
        </QueryState>
      </Section>
    </div>
    {dialog?.k === 'vrf' && <VrfDialog vrf={dialog.vrf} onClose={() => setDialog(null)} />}
    {dialog?.k === 'vrf-del' && <ConfirmDelete title={`Delete VRF ${dialog.vrf.name}`} text="A VRF can be deleted only if it has no prefixes. This action is recorded in the audit log." label="Delete VRF" run={() => api.deleteVrf(dialog.vrf.id)} onClose={() => setDialog(null)} />}
    {dialog?.k === 'vlan' && <VlanDialog vlan={dialog.vlan} onClose={() => setDialog(null)} />}
    {dialog?.k === 'vlan-del' && <ConfirmDelete title={`Delete VLAN ${dialog.vlan.vid}`} text="A VLAN can be deleted only if no interface uses it." label="Delete VLAN" run={() => api.deleteVlan(dialog.vlan.id)} onClose={() => setDialog(null)} />}
  </>
}
