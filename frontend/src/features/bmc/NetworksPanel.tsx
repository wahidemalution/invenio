import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Ellipsis, Plus, Trash2 } from 'lucide-react'
import { api, type ManagementCidr } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Pager } from '@/components/layout/Pager'
import { errorText } from '@/features/auth/messages'
import { orNone, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { NONE, PAGE_SIZE } from './bmc'
import { useListParams, useSearchText } from '@/lib/listParams'

function CidrDialog({ siteOptions, onDone }: { siteOptions: { value: string; label: string }[]; onDone: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({ site: siteOptions.length === 1 ? siteOptions[0]!.value : '', cidr: '', port: '443', description: '' }))
  const [site, setSite] = useState(initial.site)
  const [cidr, setCidr] = useState(initial.cidr)
  const [port, setPort] = useState(initial.port)
  const [description, setDescription] = useState(initial.description)
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: () => api.createManagementCidr({ site_id: site, cidr: cidr.trim(), port: Number(port), description: description.trim() || null }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['management-cidrs'] }); setCidr(''); setDescription(''); onDone() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const p = Number(port)
    if (!site || !cidr.includes('/') || !Number.isInteger(p) || p < 1 || p > 65535) { setError('Select a site, enter a network such as 192.0.2.0/24, and a port from 1 to 65535.'); return }
    setError('')
    create.mutate()
  }
  const p = Number(port)
  const siteLabel = siteOptions.find(o => o.value === site)?.label
  return <SplitEditor
    title="Add management network"
    description="The collector only connects to BMC addresses inside approved networks and ports."
    formId={formId} busy={create.isPending} dirty={changed(initial, { site, cidr, port, description })} onClose={onDone}
    submitLabel="Approve network"
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview>
      <PreviewCard title={cidr.trim() ? <code>{cidr.trim()}</code> : <span className="preview-empty">No network entered</span>} subtitle="BMC management network">
        <Facts label="Management network preview">
          <Fact label="Site" wide>{siteLabel ?? NONE}</Fact>
          <Fact label="BMC HTTPS port">{Number.isInteger(p) && p >= 1 && p <= 65535 ? p : NONE}</Fact>
          <Fact label="Description" wide>{description.trim() || NONE}</Fact>
        </Facts>
      </PreviewCard>
      <EditorNotice title="Only approved management networks are contacted; nothing is scanned." />
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate aria-label="Add management network">
      <EditorSection title="Network" description="Minimum /8 for IPv4 or /32 for IPv6. Loopback, link-local, and multicast addresses are always rejected.">
        <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="Select site" />
        <div className="field-row">
          <Field label="Network (CIDR)" value={cidr} onChange={e => setCidr(e.target.value)} spellCheck={false} placeholder="e.g. 192.0.2.0/24" autoFocus />
          <Field label="BMC HTTPS port" value={port} onChange={e => setPort(e.target.value)} inputMode="numeric" />
        </div>
        <Field label="Description" value={description} onChange={e => setDescription(e.target.value)} maxLength={200} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

function RevokeDialog({ c, onClose, onRevoked }: { c: ManagementCidr; onClose: () => void; onRevoked: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const revoke = useMutation({
    mutationFn: () => api.deleteManagementCidr(c.id),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['management-cidrs'] }); onRevoked() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open && !revoke.isPending) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>Revoke management network?</DialogTitle>
        <DialogDescription>The collector stops connecting to addresses that only this rule allows. Registered endpoints that rely on it can lose their connection.</DialogDescription></DialogHeader>
      <Facts label="Network to revoke">
        <Fact label="Site">{c.site_code}</Fact>
        <Fact label="Network"><code>{c.cidr}</code></Fact>
        <Fact label="Port">{c.port}</Fact>
      </Facts>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="outline" autoFocus disabled={revoke.isPending} onClick={onClose}>Cancel</Button>
        <Button variant="destructive" disabled={revoke.isPending} onClick={() => { setError(''); revoke.mutate() }}>{revoke.isPending ? 'Revoking…' : 'Revoke network'}</Button>
      </div>
    </DialogContent>
  </Dialog>
}

function NetworkTable({ rows, manageable, onRevoke }: { rows: ManagementCidr[]; manageable: (siteId: string) => boolean; onRevoke: (c: ManagementCidr) => void }) {
  const actions = rows.some(c => manageable(c.site_id))
  return <Table aria-label="BMC management networks">
    <TableHeader><TableRow><TableHead>Site</TableHead><TableHead>Network</TableHead><TableHead>Port</TableHead><TableHead>Description</TableHead>{actions && <TableHead className="actions-cell">Actions</TableHead>}</TableRow></TableHeader>
    <TableBody>{rows.map(c => <TableRow key={c.id}>
      <TableCell>{c.site_code}</TableCell>
      <TableCell><code>{c.cidr}</code></TableCell>
      <TableCell>{c.port}</TableCell>
      <TableCell className="wrap">{orNone(c.description)}</TableCell>
      {actions && <TableCell className="actions-cell">{manageable(c.site_id) && <div className="row-actions"><DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" id={`network-${c.id}`} aria-label={`Actions for ${c.site_code} ${c.cidr}`} title="Actions"><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => onRevoke(c)}><Trash2 />Revoke network…</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu></div>}</TableCell>}
    </TableRow>)}</TableBody>
  </Table>
}

/** Allowed management networks. The list is short and arrives whole, so it is searched here. */
export function NetworksPanel({ query }: { query: UseQueryResult<{ items: ManagementCidr[] }> }) {
  const perm = usePermission()
  const sites = useSites()
  const { get, page, set, goTo } = useListParams('n')
  const [search, setSearch] = useSearchText(get('q'), v => set({ q: v }))
  const [adding, setAdding] = useState(false)
  const [revoking, setRevoking] = useState<ManagementCidr | null>(null)
  const [notice, setNotice] = useState('')
  // The confirmation has no Radix trigger, so the focus goes back to the row's button here.
  const last = useRef<string | null>(null)
  useEffect(() => { if (!revoking && last.current) document.getElementById(`network-${last.current}`)?.focus() }, [revoking])
  const manageSites = (sites.data ?? []).filter(s => perm.can('credentials.manage', s.id))
  const canManage = manageSites.length > 0
  const q = get('q').toLowerCase(), site = get('site')
  const all = query.data?.items ?? []
  const hits = all.filter(c => (!site || c.site_id === site) && (!q || [c.site_code, c.cidr, c.description ?? ''].some(v => v.toLowerCase().includes(q))))
  const current = Math.min(page, Math.max(1, Math.ceil(hits.length / PAGE_SIZE)))
  const clear = () => { setSearch(''); set({ q: '', site: '' }) }

  return <>
    <p className="panel-hint">The collector connects only to allowed networks and ports. No network scanning is performed.</p>
    <form className="table-toolbar" role="search" aria-label="Search and filter management networks" onSubmit={e => e.preventDefault()}>
      <Field label="Search network or site" placeholder="Search network or site..." type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
      <SelectField label="Site" value={site} onChange={e => set({ site: e.target.value })} placeholder="All sites" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
      {(search || site) && <Button type="button" variant="ghost" onClick={clear}>Clear filters</Button>}
      {canManage && <Button type="button" className="toolbar-end" onClick={() => { setNotice(''); setAdding(true) }}><Plus />Add network</Button>}
    </form>
    <p className={notice ? 'rack-notice panel-notice' : 'sr-only'} role="status">{notice}</p>
    <Card className="section">
      <QueryState query={query} what="management networks" isEmpty={hits.length === 0}
        emptyText={all.length ? 'No networks match your filters.' : canManage ? 'No approved management networks yet. Add a BMC network before registering BMCs.' : 'No approved management networks yet.'}>
        <NetworkTable rows={hits.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)} manageable={id => perm.can('credentials.manage', id)}
          onRevoke={c => { setNotice(''); last.current = c.id; setRevoking(c) }} />
        <Pager label="Pages of management networks" noun={['network', 'networks']} page={current} size={PAGE_SIZE} total={hits.length} onPage={goTo} />
      </QueryState>
    </Card>
    {adding && <CidrDialog siteOptions={manageSites.map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onDone={() => setAdding(false)} />}
    {revoking && <RevokeDialog c={revoking} onClose={() => setRevoking(null)} onRevoked={() => { setNotice(`Revoked ${revoking.cidr} port ${revoking.port} at ${revoking.site_code}.`); setRevoking(null) }} />}
  </>
}
