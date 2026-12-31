import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { api, type PartType, type Vendor } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { countText, ListPage, ListTable, ListToolbar, RowMenu } from '@/features/inventory/ListPage'
import { orNone, usePermission } from '@/features/inventory/shared'
import { DeleteCatalogDialog, PartTypeDialog, VendorDialog } from './CatalogDialogs'
import { modelText, options, partKindLabel, specText, usePartTypes, useVendors } from './parts'

type Open<T> = { kind: 'add' } | { kind: 'edit' | 'delete'; item: T }
function useCatalog<T>() {
  const [dialog, setDialog] = useState<Open<T> | null>(null)
  const [notice, setNotice] = useState('')
  return {
    dialog, notice: <p className="part-notice" role="status">{notice}</p>,
    open: (d: Open<T>) => { setNotice(''); setDialog(d) },
    close: () => setDialog(null),
    done: (text: string) => { setDialog(null); setNotice(text) }
  }
}

function PartCount({ count, of, to }: { count: number; of: string; to: string }): ReactNode {
  return count ? <Link className="device-link" to={to} aria-label={`${count} ${count === 1 ? 'part' : 'parts'} of ${of}`}>{count}</Link> : '0'
}
const actions = { label: 'Actions', className: 'cell-action' }

export function PartTypesPage() {
  const writable = usePermission().global('inventory.write')
  const types = usePartTypes()
  const c = useCatalog<PartType>()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('')
  const [manufacturer, setManufacturer] = useState('')
  const all = types.data ?? []
  const q = search.trim().toLowerCase()
  const rows = all.filter(t => (!kind || t.kind === kind) && (!manufacturer || t.manufacturer_id === manufacturer) && (!q || `${modelText(t)} ${t.part_number ?? ''}`.toLowerCase().includes(q)))
  const filtered = !!(q || kind || manufacturer)
  const clear = () => { setSearch(''); setKind(''); setManufacturer('') }
  const columns = [{ label: 'Model' }, { label: 'Manufacturer' }, { label: 'Kind' }, { label: 'Part number' }, { label: 'Specification' }, { label: 'Parts', className: 'cell-num' }, ...(writable ? [actions] : [])]
  return <ListPage dialogOpen={c.dialog !== null}>
    <div className="page-header">
      <div><h1>Part Types</h1><p>Models of disks, memory, PSUs and other parts. Entered once, selected for every part.</p></div>
      {writable && <Button onClick={() => c.open({ kind: 'add' })}>Add part type</Button>}
    </div>
    <Card className="section">
      <ListToolbar label="Search and filter part types" filtered={filtered} onClear={clear} count={types.isSuccess ? countText(rows.length, all.length, 'part type', 'part types') : ''}>
        <Field label="Search part types" placeholder="Model or part number" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Kind" value={kind} onChange={e => setKind(e.target.value)} placeholder="All kinds" options={options(partKindLabel)} />
        <SelectField label="Manufacturer" value={manufacturer} onChange={e => setManufacturer(e.target.value)} placeholder="All manufacturers"
          options={[...new Map(all.map(t => [t.manufacturer_id, t.manufacturer]))].map(([value, label]) => ({ value, label }))} />
      </ListToolbar>
      {c.notice}
      <ListTable label="Part types" what="part types" className="types-table" columns={columns} query={types} isEmpty={!rows.length} filtered={filtered} onClear={clear}
        emptyText="No part types yet." noMatchText="No part types match your filters.">
        <TableBody>{rows.map(t => <TableRow key={t.id}>
          <TableCell className="wrap"><div className="identity"><strong>{t.model}</strong></div></TableCell>
          <TableCell>{t.manufacturer}</TableCell>
          <TableCell>{partKindLabel[t.kind]}</TableCell>
          <TableCell className="wrap">{orNone(t.part_number)}</TableCell>
          <TableCell>{orNone(specText(t))}</TableCell>
          <TableCell className="cell-num"><PartCount count={t.part_count} of={modelText(t)} to={`/infrastructure/parts?type=${t.id}`} /></TableCell>
          {writable && <TableCell className="cell-action"><RowMenu of={modelText(t)} onEdit={() => c.open({ kind: 'edit', item: t })} onDelete={t.part_count ? undefined : () => c.open({ kind: 'delete', item: t })} /></TableCell>}
        </TableRow>)}</TableBody>
      </ListTable>
    </Card>
    {c.dialog?.kind === 'add' && <PartTypeDialog onClose={c.close} onSaved={t => c.done(`${modelText(t)} is added.`)} />}
    {c.dialog?.kind === 'edit' && <PartTypeDialog type={c.dialog.item} onClose={c.close} onSaved={t => c.done(`${modelText(t)} is updated.`)} />}
    {c.dialog?.kind === 'delete' && <DeleteCatalogDialog name={modelText(c.dialog.item)} noun="part type" run={api.deletePartType.bind(null, c.dialog.item.id)} onClose={c.close}
      onDone={c.done.bind(null, `${modelText(c.dialog.item)} is deleted.`)} />}
  </ListPage>
}

export function VendorsPage() {
  const writable = usePermission().global('inventory.write')
  const vendors = useVendors()
  const c = useCatalog<Vendor>()
  const [search, setSearch] = useState('')
  const all = vendors.data ?? []
  const q = search.trim().toLowerCase()
  const rows = all.filter(v => !q || [v.name, v.contact_name, v.phone, v.email].join(' ').toLowerCase().includes(q))
  const columns = [{ label: 'Name' }, { label: 'Contact person' }, { label: 'Phone' }, { label: 'Email' }, { label: 'Parts', className: 'cell-num' }, ...(writable ? [actions] : [])]
  return <ListPage dialogOpen={c.dialog !== null}>
    <div className="page-header">
      <div><h1>Vendors</h1><p>Companies that sold the parts, with their contact details.</p></div>
      {writable && <Button onClick={() => c.open({ kind: 'add' })}>Add vendor</Button>}
    </div>
    <Card className="section">
      <ListToolbar label="Search vendors" filtered={!!q} onClear={() => setSearch('')} count={vendors.isSuccess ? countText(rows.length, all.length, 'vendor', 'vendors') : ''}>
        <Field label="Search vendors by name or contact" placeholder="Name, contact, phone, email" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
      </ListToolbar>
      {c.notice}
      <ListTable label="Vendors" what="vendors" className="types-table" columns={columns} query={vendors} isEmpty={!rows.length} filtered={!!q} onClear={() => setSearch('')}
        emptyText="No vendors yet." noMatchText="No vendors match your search.">
        <TableBody>{rows.map(v => <TableRow key={v.id}>
          <TableCell className="wrap"><div className="identity"><strong>{v.name}</strong>{v.notes && <small>{v.notes}</small>}</div></TableCell>
          <TableCell className="wrap">{orNone(v.contact_name)}</TableCell>
          <TableCell>{orNone(v.phone)}</TableCell>
          <TableCell className="wrap">{v.email ? <a className="device-link" href={`mailto:${v.email}`}>{v.email}</a> : orNone(null)}</TableCell>
          <TableCell className="cell-num"><PartCount count={v.part_count} of={v.name} to={`/infrastructure/parts?vendor=${v.id}`} /></TableCell>
          {writable && <TableCell className="cell-action"><RowMenu of={v.name} onEdit={() => c.open({ kind: 'edit', item: v })} onDelete={v.part_count ? undefined : () => c.open({ kind: 'delete', item: v })} /></TableCell>}
        </TableRow>)}</TableBody>
      </ListTable>
    </Card>
    {c.dialog?.kind === 'add' && <VendorDialog onClose={c.close} onSaved={v => c.done(`${v.name} is added.`)} />}
    {c.dialog?.kind === 'edit' && <VendorDialog vendor={c.dialog.item} onClose={c.close} onSaved={v => c.done(`${v.name} is updated.`)} />}
    {c.dialog?.kind === 'delete' && <DeleteCatalogDialog name={c.dialog.item.name} noun="vendor" run={api.deleteVendor.bind(null, c.dialog.item.id)} onClose={c.close} onDone={c.done.bind(null, `${c.dialog.item.name} is deleted.`)} />}
  </ListPage>
}
