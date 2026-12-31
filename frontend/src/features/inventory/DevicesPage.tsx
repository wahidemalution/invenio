import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type Device, type DeviceFilters } from '@/api/client'
import { Pager } from '@/components/layout/Pager'
import { useListParams, useSearchText } from '@/lib/listParams'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Status } from '@/components/status/Status'
import { categoryLabel, lifecycleLabel, unitRange } from './elevation'
import { AddDevicesDialog } from './AddDevicesDialog'
import { DeviceDialog } from './DeviceDialog'
import { ImportDialog } from './ImportDialog'
import { ListPage, ListTable, ListToolbar } from './ListPage'
import { LifecycleStatus, NONE, useSites, usePermission } from './shared'

/** Rack and U range on two lines, the mounting note of a device beside the rack, or that it is not installed. */
export function DeviceLocation({ device: d }: { device: Pick<Device, 'placement' | 'mounting_note'> }) {
  if (d.placement) return <div className="identity"><strong>{d.placement.rack_code}</strong><small>{unitRange(d.placement.start_u, d.placement.height_u)}</small></div>
  return d.mounting_note ? <>{d.mounting_note}</> : <span className="muted">Not installed</span>
}

const PAGE_SIZE = 20
const columns = ['Device', 'Hostname', 'Asset tag', 'Type', 'Site', 'Location', 'Status'].map(label => ({ label }))

export function DevicesPage() {
  const perm = usePermission()
  const sites = useSites()
  const { get, page, set, goTo } = useListParams()
  const [search, setSearch] = useSearchText(get('q'), v => set({ q: v }))
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const [several, setSeveral] = useState(false)
  const [notice, setNotice] = useState('')
  const top = useRef<HTMLDivElement>(null)
  const filters: DeviceFilters = { q: get('q') || undefined, site_id: get('site') || undefined, category: get('category') || undefined, lifecycle: get('status') || undefined,
    unplaced: get('unplaced') === '1' || undefined, include_archived: get('archived') === '1' || undefined }
  const devices = useQuery({ queryKey: ['devices', 'page', filters, page], queryFn: async () => ({ ...await api.devicePage(filters, page, PAGE_SIZE), page }), placeholderData: keepPreviousData })
  const list = devices.data
  const rows = list?.items ?? []
  const total = list?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  // The last row of the last page was removed, or the address is old.
  const beyond = !!list && !devices.isPlaceholderData && page > lastPage
  useEffect(() => { if (beyond) goTo(lastPage, true) }, [beyond, lastPage, goTo])
  const writable = perm.can('inventory.write')
  const filtered = !!search.trim() || Object.values(filters).some(Boolean)
  const clear = () => { setSearch(''); set({ q: '', site: '', category: '', status: '', unplaced: '', archived: '' }) }

  return <ListPage dialogOpen={creating || importing || several}>
    <div className="page-header">
      <div><h1>Devices</h1><p>Track physical devices and their locations.</p></div>
      {writable && <div className="form-actions">
        <Button variant="outline" onClick={() => setImporting(true)}>Import CSV</Button>
        <Button variant="outline" onClick={() => { setNotice(''); setSeveral(true) }}>Add several</Button>
        <Button onClick={() => { setNotice(''); setCreating(true) }}>Add device</Button>
      </div>}
    </div>
    <div ref={top} className="scroll-anchor"><Card className="section">
      <ListToolbar label="Search and filter devices" filtered={filtered} onClear={clear}>
        <Field label="Search devices" placeholder="Name, hostname, tag, serial" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Site" value={get('site')} onChange={e => set({ site: e.target.value })} placeholder="All sites"
          options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Category" value={get('category')} onChange={e => set({ category: e.target.value })} placeholder="All categories"
          options={Object.entries(categoryLabel).map(([value, label]) => ({ value, label }))} />
        <SelectField label="Status" value={get('status')} onChange={e => set({ status: e.target.value })} placeholder="All statuses"
          options={Object.entries(lifecycleLabel).map(([value, label]) => ({ value, label }))} />
        <CheckField label="Not installed in a rack" checked={!!filters.unplaced} onChange={e => set({ unplaced: e.target.checked ? '1' : '' })} />
        <CheckField label="Show archived" checked={!!filters.include_archived} onChange={e => set({ archived: e.target.checked ? '1' : '' })} />
      </ListToolbar>
      <p className="part-notice" role="status">{notice}</p>
      <ListTable label="Devices" what="devices" className="devices-table" columns={columns} query={devices} busy={devices.isPlaceholderData || beyond} isEmpty={!rows.length} filtered={filtered} onClear={clear}
        emptyText="No devices yet." noMatchText="No devices match your search or filters.">
        <TableBody>{rows.map(d => <TableRow key={d.id}>
          <TableCell className="wrap"><Link className="row-link" to={`/infrastructure/devices/${d.id}`}><strong>{d.name}</strong><small>{categoryLabel[d.category] ?? d.category}</small></Link></TableCell>
          <TableCell className="mono wrap">{d.hostname || <Missing what="No hostname" />}</TableCell>
          <TableCell className="mono">{d.asset_tag || <Missing what="No asset tag" />}</TableCell>
          <TableCell className="wrap">{d.manufacturer_name} {d.type_model}</TableCell>
          <TableCell>{d.site_code}</TableCell>
          <TableCell><DeviceLocation device={d} /></TableCell>
          <TableCell>{d.archived_at ? <Status tone="unknown">Archived</Status> : <LifecycleStatus value={d.lifecycle} />}</TableCell>
        </TableRow>)}</TableBody>
      </ListTable>
      {/* The pager says nothing about an empty result, so it is announced here. */}
      <p className="sr-only" role="status">{devices.isSuccess && !devices.isPlaceholderData && total === 0 ? '0 devices' : ''}</p>
      {!devices.isError && <Pager label="Pages of devices" noun={['device', 'devices']} page={Math.min(list?.page ?? 1, lastPage)} size={PAGE_SIZE} total={total}
        onPage={n => { goTo(n); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />}
    </Card></div>
    {creating && <DeviceDialog onClose={() => setCreating(false)} />}
    {importing && <ImportDialog onClose={() => setImporting(false)} />}
    {several && <AddDevicesDialog onClose={() => setSeveral(false)} onDone={text => { setSeveral(false); setNotice(text) }} />}
  </ListPage>
}

/** The missing-data marker, read out as words. */
function Missing({ what }: { what: string }) {
  return <span className="muted" title={what}><span aria-hidden="true">{NONE}</span><span className="sr-only">{what}</span></span>
}
