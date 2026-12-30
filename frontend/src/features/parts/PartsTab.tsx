import { useQuery } from '@tanstack/react-query'
import { api, type Device } from '@/api/client'
import { Section } from '@/components/layout/Section'
import { Button } from '@/components/ui/button'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ListPage, ListTable } from '@/features/inventory/ListPage'
import { orNone } from '@/features/inventory/shared'
import { bySlot, partKindLabel } from './parts'
import { PartActions, PartModel, PartSerial, usePartDialogs, Warranty } from './PartRows'

const columns = [{ label: 'Kind' }, { label: 'Slot' }, { label: 'Part' }, { label: 'Serial number' }, { label: 'Warranty' }, { label: 'Actions', className: 'cell-action' }]
const order = Object.keys(partKindLabel)
const MOST = 200

/** The recorded parts of one device. What the BMC reports is on the Health tab. */
export function PartsTab({ device, writable }: { device: Device; writable: boolean }) {
  const parts = useQuery({ queryKey: ['parts', 'device', device.id], queryFn: () => api.parts({ device_id: device.id }, 1, MOST) })
  const d = usePartDialogs(device)
  const rows = [...(parts.data?.items ?? [])].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || bySlot(a, b))
  const total = parts.data?.total ?? 0
  return <ListPage dialogOpen={d.dialogOpen}>
    <Section title="Parts" detail={parts.data ? `${total} recorded${total > MOST ? `, the first ${MOST} shown` : ''}` : undefined}
      aside={writable && <div className="form-actions"><Button size="sm" variant="outline" onClick={() => d.open({ kind: 'spare' })}>Install spare</Button><Button size="sm" onClick={() => d.open({ kind: 'add' })}>Add parts</Button></div>}>
      {d.notice}
      <ListTable label={`Parts in ${device.name}`} what="parts" className="parts-table" columns={columns} query={parts} isEmpty={!rows.length} filtered={false} onClear={() => {}}
        emptyText="No parts recorded for this device yet." noMatchText="">
        <TableBody>{rows.map(p => <TableRow key={p.id}>
          <TableCell>{partKindLabel[p.kind]}</TableCell>
          <TableCell className="wrap">{orNone(p.slot)}</TableCell>
          <TableCell className="wrap"><PartModel part={p} /></TableCell>
          <TableCell className="wrap"><PartSerial part={p} /></TableCell>
          <TableCell><Warranty until={p.warranty_until} /></TableCell>
          <TableCell className="cell-action"><PartActions part={p} onOpen={d.open} /></TableCell>
        </TableRow>)}</TableBody>
      </ListTable>
    </Section>
    {d.dialogs}
  </ListPage>
}
