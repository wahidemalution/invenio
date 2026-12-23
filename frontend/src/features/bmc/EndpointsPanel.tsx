import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import type { BmcEndpoint } from '@/api/client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Status } from '@/components/status/Status'
import { QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { connectivityOptions, connectivityView, NONE, PAGE_SIZE, statusView } from './bmc'
import { useListParams, useSearchText } from '@/lib/listParams'

/** One page of endpoints together with the page number it answers. */
export interface EndpointList { items: BmcEndpoint[]; total: number; registered: number; page: number }

const columns = ['Device', 'Site', 'BMC address', 'Status', 'Connectivity', 'Monitoring']

function EndpointTable({ list, siteCode, busy }: { list?: EndpointList; siteCode: (id: string) => string; busy: boolean }) {
  return <Table aria-label="BMC endpoints" aria-busy={busy}>
    <TableHeader><TableRow><TableHead className="row-no">No.</TableHead>{columns.map(c => <TableHead key={c}>{c}</TableHead>)}</TableRow></TableHeader>
    <TableBody className={busy && list ? 'stale-rows' : undefined}>
      {!list && Array.from({ length: PAGE_SIZE }, (_, i) => <TableRow key={i} aria-hidden="true">{Array.from({ length: columns.length + 1 }, (_, c) => <TableCell key={c}><span className="skeleton" /></TableCell>)}</TableRow>)}
      {list?.items.map((e, i) => {
        const st = statusView(e)
        const conn = connectivityView(e.connectivity)
        return <TableRow key={e.id}>
          <TableCell className="row-no">{(list.page - 1) * PAGE_SIZE + i + 1}</TableCell>
          <TableCell><Link className="row-link" to={`/infrastructure/devices/${e.device_id}`}><strong>{e.device_name}</strong></Link></TableCell>
          <TableCell>{siteCode(e.site_id)}</TableCell>
          <TableCell><code>{e.host}:{e.port}</code></TableCell>
          {/* Ready is the normal case: neutral, so that green stays for a BMC that really answers. */}
          <TableCell>{st.tone === 'healthy' ? <Badge variant="outline" className="status">{st.label}</Badge> : <Status tone={st.tone}>{st.label}</Status>}</TableCell>
          <TableCell>{e.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</TableCell>
          <TableCell>{e.monitoring_enabled ? 'Enabled' : 'Disabled'}</TableCell>
        </TableRow>
      })}
    </TableBody>
  </Table>
}

export function EndpointsPanel({ query }: { query: UseQueryResult<EndpointList> }) {
  const perm = usePermission()
  const sites = useSites()
  const { get, page, set, goTo } = useListParams()
  const [search, setSearch] = useSearchText(get('q'), v => set({ q: v }))
  const top = useRef<HTMLDivElement>(null)
  const canManage = (sites.data ?? []).some(s => perm.can('credentials.manage', s.id))
  const codes = new Map((sites.data ?? []).map(s => [s.id, s.code]))
  const list = query.data
  const lastPage = Math.max(1, Math.ceil((list?.total ?? 0) / PAGE_SIZE))
  // The last row of the last page was removed, or the address is old.
  const beyond = !!list && !query.isPlaceholderData && page > lastPage
  useEffect(() => { if (beyond) goTo(lastPage, true) }, [beyond, lastPage, goTo])
  const filtered = !!(search || get('site') || get('connectivity'))
  const clear = () => { setSearch(''); set({ q: '', site: '', connectivity: '' }) }
  const empty = !!list && list.total === 0

  return <div ref={top} className="scroll-anchor">
    <form className="table-toolbar" role="search" aria-label="Search and filter BMC endpoints" onSubmit={e => e.preventDefault()}>
      <Field label="Search devices or IP addresses" placeholder="Search devices or IP addresses..." type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
      <SelectField label="Site" value={get('site')} onChange={e => set({ site: e.target.value })} placeholder="All sites" options={(sites.data ?? []).map(s => ({ value: s.id, label: s.code }))} />
      <SelectField label="Connectivity" value={get('connectivity')} onChange={e => set({ connectivity: e.target.value })} placeholder="All connectivity" options={connectivityOptions} />
      {filtered && <Button type="button" variant="ghost" onClick={clear}>Clear filters</Button>}
      {canManage && <Button asChild className="toolbar-end"><Link to="/settings/collectors/import">Import CSV</Link></Button>}
    </form>
    <Card className="section">
      {query.isPending ? <><p className="sr-only" role="status">Loading BMC endpoints…</p><EndpointTable siteCode={() => NONE} busy /></>
        : <QueryState query={query} what="BMC endpoints" isEmpty={empty}
          emptyText={list?.registered ? 'No endpoints match your filters.' : canManage ? 'No BMC endpoints registered. Register one from the BMC tab of a device, or import a CSV file.' : 'No BMC endpoints registered.'}>
          <EndpointTable list={list} siteCode={id => codes.get(id) ?? NONE} busy={query.isPlaceholderData} />
          <Pager label="Pages of BMC endpoints" noun={['endpoint', 'endpoints']} page={Math.min(list?.page ?? 1, lastPage)} size={PAGE_SIZE} total={list?.total ?? 0}
            onPage={n => { goTo(n); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />
        </QueryState>}
    </Card>
  </div>
}
