import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api, type IpAddress, type Prefix } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Status } from '@/components/status/Status'
import { AddressDialog } from './AddressesPage'
import { ipamStatusLabel, ipamStatusTone } from './ipam'
import { orNone, QueryState } from './shared'

/** The addresses recorded in one network and the device that uses each (ADR-0014). */
export function PrefixAddresses({ prefix, writable }: { prefix: Prefix; writable: boolean }) {
  const list = useQuery({ queryKey: ['addresses', { prefix_id: prefix.id }], queryFn: () => api.addresses({ prefix_id: prefix.id }) })
  const [dialog, setDialog] = useState<null | { address?: IpAddress }>(null)
  const items = list.data?.items ?? []
  return <div className="prefix-addresses">
    <div className="section-actions">
      <h4>IPs used</h4>
      {writable && <Button size="sm" variant="outline" aria-label={`Add IP to ${prefix.network}`} onClick={() => setDialog({})}>Add IP</Button>}
    </div>
    <QueryState query={list} what="addresses" isEmpty={items.length === 0} emptyText="No IPs recorded in this network yet.">
      <div className="table-scroll"><Table aria-label={`IPs used in ${prefix.network}`}>
        <TableHeader><TableRow><TableHead>IP</TableHead><TableHead>Device</TableHead><TableHead>Status</TableHead><TableHead>Description</TableHead>
          {writable && <TableHead className="cell-action">Actions</TableHead>}</TableRow></TableHeader>
        <TableBody>{items.map(a => <TableRow key={a.id}>
          <TableCell className="mono">{a.address}</TableCell>
          <TableCell>{a.device_id
            ? <><Link className="device-link" to={`/infrastructure/devices/${a.device_id}`}>{a.device_name}</Link>{a.interface_name && <small className="block muted">{a.interface_name}</small>}</>
            : <span className="muted">Not assigned to a device</span>}</TableCell>
          <TableCell><Status tone={ipamStatusTone[a.status]}>{ipamStatusLabel[a.status]}</Status></TableCell>
          <TableCell className="wrap">{orNone(a.description)}</TableCell>
          {writable && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Edit ${a.address}`} onClick={() => setDialog({ address: a })}>Edit</Button></TableCell>}
        </TableRow>)}</TableBody>
      </Table></div>
      {list.data?.next_cursor && <p className="field-hint"><Link to={`/ipam/addresses?prefix_id=${prefix.id}`}>View all IPs in {prefix.network}</Link></p>}
    </QueryState>
    {dialog && <AddressDialog address={dialog.address} siteId={prefix.site_id ?? undefined} onClose={() => setDialog(null)} />}
  </div>
}
