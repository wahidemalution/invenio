import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type ManagementCidr } from '@/api/client'
import { Button } from '@/components/ui/button'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { orNone, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { connectivityView, NONE, statusView } from './bmc'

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

function CidrTable({ items, manageable }: { items: ManagementCidr[]; manageable: (siteId: string) => boolean }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteManagementCidr(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['management-cidrs'] }),
    onError: err => setError(errorText(err))
  })
  return <>
    <FormError>{error}</FormError>
    <div className="table-scroll"><Table aria-label="BMC management networks">
      <TableHeader><TableRow><TableHead>Site</TableHead><TableHead>Network</TableHead><TableHead>Port</TableHead><TableHead>Description</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
      <TableBody>{items.map(c => <TableRow key={c.id}>
        <TableCell>{c.site_code}</TableCell>
        <TableCell><code>{c.cidr}</code></TableCell>
        <TableCell>{c.port}</TableCell>
        <TableCell className="wrap">{orNone(c.description)}</TableCell>
        <TableCell>{manageable(c.site_id) && <Button variant="ghost" size="sm" disabled={remove.isPending}
          onClick={() => { setError(''); remove.mutate(c.id) }} aria-label={`Revoke approval for ${c.cidr} port ${c.port}`}>Revoke</Button>}</TableCell>
      </TableRow>)}</TableBody>
    </Table></div>
  </>
}

/** Settings → Collectors & Credentials: approved management networks and every BMC endpoint. */
export function ManagementCidrsPage() {
  const perm = usePermission()
  const sites = useSites()
  const [adding, setAdding] = useState(false)
  const cidrs = useQuery({ queryKey: ['management-cidrs'], queryFn: () => api.managementCidrs() })
  const endpoints = useInfiniteQuery({
    queryKey: ['bmc-endpoints'],
    queryFn: ({ pageParam }) => api.bmcEndpoints({}, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const manageSites = (sites.data ?? []).filter(s => perm.can('credentials.manage', s.id))
  const canManage = manageSites.length > 0
  const rows = endpoints.data?.pages.flatMap(p => p.items) ?? []

  return <>
    <div className="page-header">
      <div><h1>Collectors &amp; Credentials</h1><p><span>Management networks the collector may connect to, and registered BMCs. BMC passwords are never shown.</span></p></div>
      {canManage && <div className="form-actions"><Button asChild variant="outline"><Link to="/settings/collectors/import">Import BMCs from CSV</Link></Button></div>}
    </div>
    <div className="stack">
      <Section title="BMC management networks" detail="The collector only connects to addresses within these networks and ports. No network scanning is performed.">
        <div className="section-body">
          {canManage && <div className="form-actions panel-actions"><Button onClick={() => setAdding(true)}>Add network</Button></div>}
          {adding && <CidrDialog siteOptions={manageSites.map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onDone={() => setAdding(false)} />}
          <QueryState query={cidrs} what="management networks" isEmpty={!cidrs.data?.items.length}
            emptyText={canManage ? 'No approved management networks yet. Add a BMC network before registering BMCs.' : 'No approved management networks yet.'}>
            <CidrTable items={cidrs.data?.items ?? []} manageable={id => perm.can('credentials.manage', id)} />
          </QueryState>
        </div>
      </Section>
      <Section title="BMC endpoints" detail="Register a BMC from the BMC tab on a device page, or import from CSV.">
        <div className="section-body">
          <QueryState query={endpoints} what="BMC endpoints" isEmpty={rows.length === 0} emptyText="No registered BMCs yet.">
            <div className="table-scroll"><Table aria-label="BMC endpoints">
              <TableHeader><TableRow><TableHead>Device</TableHead><TableHead>Address</TableHead><TableHead>Status</TableHead><TableHead>Connectivity</TableHead><TableHead>Monitoring</TableHead></TableRow></TableHeader>
              <TableBody>{rows.map(e => {
                const st = statusView(e)
                const conn = connectivityView(e.connectivity)
                return <TableRow key={e.id}>
                  <TableCell><Link className="device-link" to={`/infrastructure/devices/${e.device_id}`}>{e.device_name}</Link></TableCell>
                  <TableCell><code>{e.host}:{e.port}</code></TableCell>
                  <TableCell><Status tone={st.tone}>{st.label}</Status></TableCell>
                  <TableCell>{e.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</TableCell>
                  <TableCell>{e.monitoring_enabled ? 'Enabled' : 'Disabled'}</TableCell>
                </TableRow>
              })}</TableBody>
            </Table></div>
            {endpoints.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={endpoints.isFetchingNextPage} onClick={() => void endpoints.fetchNextPage()}>
              {endpoints.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>}
          </QueryState>
        </div>
      </Section>
    </div>
  </>
}
