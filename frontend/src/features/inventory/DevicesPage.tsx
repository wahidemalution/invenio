import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { api, type Device, type DeviceFilters } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { categoryLabel, lifecycleLabel, unitRange } from './elevation'
import { DeviceDialog } from './DeviceDialog'
import { ImportDialog } from './ImportDialog'
import { LifecycleStatus, orNone, useSites, usePermission } from './shared'

/** Rack and U range, the mounting note for 0U devices, or the missing-data marker. */
export function deviceLocation(d: Pick<Device, 'placement' | 'mounting_note'>): string {
  if (d.placement) return `${d.placement.rack_code}, ${unitRange(d.placement.start_u, d.placement.height_u)}`
  return orNone(d.mounting_note)
}

export function DevicesPage() {
  const perm = usePermission()
  const sites = useSites()
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [f, setF] = useState<Omit<DeviceFilters, 'q'>>({})
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const filters: DeviceFilters = { ...f, q: q || undefined }
  const devices = useInfiniteQuery({
    queryKey: ['devices', filters],
    queryFn: ({ pageParam }) => api.devices(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = devices.data?.pages.flatMap(p => p.items) ?? []
  const writable = perm.can('inventory.write')

  let body
  if (devices.isPending) body = <p className="empty" role="status">Loading devices…</p>
  else if (devices.isError) body = <div className="empty" role="alert">{errorText(devices.error)} <Button variant="link" onClick={() => void devices.refetch()}>Try again</Button></div>
  else if (!rows.length) body = <p className="empty">No devices match your search or filters.</p>
  else body = <>
    <Table aria-label="Devices">
      <TableHeader><TableRow>
        <TableHead>Name</TableHead><TableHead>Hostname</TableHead><TableHead>Asset tag</TableHead><TableHead>Type</TableHead><TableHead>Site</TableHead><TableHead>Location</TableHead><TableHead>Status</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(d => <TableRow key={d.id}>
        <TableCell><Link className="row-link" to={`/infrastructure/devices/${d.id}`}><strong>{d.name}</strong><small>{categoryLabel[d.category] ?? d.category}</small></Link></TableCell>
        <TableCell className="mono">{orNone(d.hostname)}</TableCell>
        <TableCell className="mono">{orNone(d.asset_tag)}</TableCell>
        <TableCell>{d.manufacturer_name} {d.type_model}</TableCell>
        <TableCell>{d.site_code}</TableCell>
        <TableCell>{deviceLocation(d)}</TableCell>
        <TableCell>{d.archived_at ? <Status tone="unknown">Archived</Status> : <LifecycleStatus value={d.lifecycle} />}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {devices.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void devices.fetchNextPage()} disabled={devices.isFetchingNextPage}>
      {devices.isFetchingNextPage ? 'Loading…' : 'Load more devices'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Devices</h1><p><span>Inventory of servers, switches, PDUs, and storage with their physical locations.</span></p></div>
      {writable && <div className="form-actions">
        <Button variant="outline" onClick={() => setImporting(true)}>Import CSV</Button>
        <Button onClick={() => setCreating(true)}>Add device</Button>
      </div>}
    </div>
    <Section title="All devices">
      <form className="filter-bar" role="search" aria-label="Search and filter devices" onSubmit={e => e.preventDefault()}>
        <Field label="Search devices" placeholder="Name, hostname, asset tag, or serial number" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Site" value={f.site_id ?? ''} onChange={e => setF({ ...f, site_id: e.target.value || undefined })} placeholder="All sites"
          options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Category" value={f.category ?? ''} onChange={e => setF({ ...f, category: e.target.value || undefined })} placeholder="All categories"
          options={Object.entries(categoryLabel).map(([value, label]) => ({ value, label }))} />
        <SelectField label="Status" value={f.lifecycle ?? ''} onChange={e => setF({ ...f, lifecycle: e.target.value || undefined })} placeholder="All statuses"
          options={Object.entries(lifecycleLabel).map(([value, label]) => ({ value, label }))} />
        <div className="filter-toggles">
          <CheckField label="Not installed in a rack" checked={!!f.unplaced} onChange={e => setF({ ...f, unplaced: e.target.checked })} />
          <CheckField label="Show archived" checked={!!f.include_archived} onChange={e => setF({ ...f, include_archived: e.target.checked })} />
        </div>
      </form>
      {body}
    </Section>
    {creating && <DeviceDialog onClose={() => setCreating(false)} />}
    {importing && <ImportDialog onClose={() => setImporting(false)} />}
  </>
}
