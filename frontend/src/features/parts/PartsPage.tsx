import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type PartFilters } from '@/api/client'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ListPage, ListTable, ListToolbar } from '@/features/inventory/ListPage'
import { usePermission, useSites } from '@/features/inventory/shared'
import { useListParams, useSearchText } from '@/lib/listParams'
import { options, partKindLabel, partStatusLabel, partStatusTone, typeLabel, usePartTypes, useVendors } from './parts'
import { PartActions, PartModel, PartSerial, usePartDialogs, Warranty } from './PartRows'

const PAGE_SIZE = 20
const columns = [{ label: 'Kind' }, { label: 'Part' }, { label: 'Serial number' }, { label: 'Location' }, { label: 'Status' }, { label: 'Warranty' }, { label: 'Actions', className: 'cell-action' }]

export function PartsPage() {
  const perm = usePermission()
  const sites = useSites()
  const types = usePartTypes()
  const vendors = useVendors()
  const { get, page, set, goTo } = useListParams()
  const [search, setSearch] = useSearchText(get('q'), v => set({ q: v }))
  const top = useRef<HTMLDivElement>(null)
  const d = usePartDialogs()
  const filters: PartFilters = { q: get('q') || undefined, kind: get('kind') || undefined, status: get('status') || undefined, site_id: get('site') || undefined,
    type_id: get('type') || undefined, vendor_id: get('vendor') || undefined, warranty: get('warranty') || undefined, no_serial: get('no_serial') === '1' || undefined }
  const parts = useQuery({ queryKey: ['parts', 'page', filters, page], queryFn: async () => ({ ...await api.parts(filters, page, PAGE_SIZE), page }), placeholderData: keepPreviousData })
  const rows = parts.data?.items ?? []
  const total = parts.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  // The last row of the last page moved away, or the address is old.
  const beyond = !!parts.data && !parts.isPlaceholderData && page > lastPage
  useEffect(() => { if (beyond) goTo(lastPage, true) }, [beyond, lastPage, goTo])
  const filtered = !!search.trim() || Object.values(filters).some(Boolean)
  const clear = () => { setSearch(''); set({ q: '', kind: '', status: '', site: '', type: '', vendor: '', warranty: '', no_serial: '' }) }

  return <ListPage dialogOpen={d.dialogOpen}>
    <div className="page-header">
      <div><h1>Parts</h1><p>Disks, memory, PSUs and other parts, installed or spare.</p></div>
      {perm.can('inventory.write') && <div className="form-actions"><Button onClick={() => d.open({ kind: 'add' })}>Add parts</Button></div>}
    </div>
    <div ref={top} className="scroll-anchor"><Card className="section">
      <ListToolbar label="Search and filter parts" filtered={filtered} onClear={clear}>
        <Field label="Search parts" placeholder="Serial, model, device" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Kind" value={get('kind')} onChange={e => set({ kind: e.target.value })} placeholder="All kinds" options={options(partKindLabel)} />
        <SelectField label="Status" value={get('status')} onChange={e => set({ status: e.target.value })} placeholder="All statuses" options={options(partStatusLabel)} />
        <SelectField label="Site" value={get('site')} onChange={e => set({ site: e.target.value })} placeholder="All sites" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Warranty" value={get('warranty')} onChange={e => set({ warranty: e.target.value })} placeholder="Any warranty"
          options={[{ value: 'soon', label: 'Ends within 90 days' }, { value: 'expired', label: 'Expired' }, { value: 'none', label: 'Not recorded' }]} />
        <SelectField label="Vendor" value={get('vendor')} onChange={e => set({ vendor: e.target.value })} placeholder="All vendors" options={(vendors.data ?? []).map(v => ({ value: v.id, label: v.name }))} />
        {/* Reached from the Part Types page; the search box finds a model too. */}
        {get('type') && <SelectField label="Part type" value={get('type')} onChange={e => set({ type: e.target.value })} placeholder="All part types" options={(types.data ?? []).map(t => ({ value: t.id, label: typeLabel(t) }))} />}
        <CheckField label="No serial" checked={!!filters.no_serial} onChange={e => set({ no_serial: e.target.checked ? '1' : '' })} />
      </ListToolbar>
      {d.notice}
      <ListTable label="Parts" what="parts" className="parts-table" columns={columns} query={parts} busy={parts.isPlaceholderData || beyond} isEmpty={!rows.length} filtered={filtered} onClear={clear}
        emptyText="No parts recorded yet." noMatchText="No parts match your search or filters.">
        <TableBody>{rows.map(p => <TableRow key={p.id}>
          <TableCell>{partKindLabel[p.kind]}</TableCell>
          <TableCell className="wrap"><PartModel part={p} /></TableCell>
          <TableCell className="wrap"><PartSerial part={p} /></TableCell>
          <TableCell className="wrap"><div className="identity">{p.device_id
            ? <><Link className="device-link" to={`/infrastructure/devices/${p.device_id}?tab=parts`}>{p.device_name}</Link><small>{[p.slot, p.site_code].filter(Boolean).join(' · ')}</small></>
            : p.site_code}</div></TableCell>
          <TableCell><Status tone={partStatusTone[p.status]}>{partStatusLabel[p.status]}</Status></TableCell>
          <TableCell><Warranty until={p.warranty_until} /></TableCell>
          <TableCell className="cell-action"><PartActions part={p} onOpen={d.open} /></TableCell>
        </TableRow>)}</TableBody>
      </ListTable>
      <p className="sr-only" role="status">{parts.isSuccess && !parts.isPlaceholderData && total === 0 ? '0 parts' : ''}</p>
      {!parts.isError && <Pager label="Pages of parts" noun={['part', 'parts']} page={Math.min(parts.data?.page ?? 1, lastPage)} size={PAGE_SIZE} total={total}
        onPage={n => { goTo(n); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />}
    </Card></div>
    {d.dialogs}
  </ListPage>
}
