import { useEffect, useRef } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type AuditEvent } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { QueryState } from '@/features/inventory/shared'
import { useListParams, useSearchText } from '@/lib/listParams'
import { formatTime, useDisplayTimezone } from '@/lib/time'

const PAGE_SIZE = 20

const actions: Record<string, string> = {
  'auth.login': 'Sign-in',
  'auth.logout': 'Sign-out',
  'auth.mfa_verify': 'Two-step verification',
  'auth.mfa_setup': 'Two-step verification setup started',
  'auth.mfa_enabled': 'Two-step verification enabled',
  'auth.password_change': 'Password changed',
  'auth.reauth': 'Identity reconfirmed',
  'authz.denied': 'Access denied',
  'users.bootstrap_admin': 'First administrator created',
  'users.create': 'User created',
  'users.password_reset': 'Temporary password set',
  'users.disable': 'User disabled',
  'users.enable': 'User enabled',
  'users.grant_role': 'Role granted',
  'users.revoke_role': 'Role revoked',
  'sites.create': 'Site created'
}

const results: Record<AuditEvent['result'], { tone: Tone; label: string }> = {
  success: { tone: 'healthy', label: 'Success' },
  denied: { tone: 'critical', label: 'Denied' },
  failure: { tone: 'warning', label: 'Failed' }
}

/** Names of the changed thing, shown so that a search result explains itself. */
const names = ['name', 'label', 'host', 'address', 'cidr', 'network', 'device']

function detailText(e: AuditEvent) {
  const d = e.details as Record<string, unknown>
  const parts: string[] = []
  if (typeof d.reason === 'string') parts.push(`reason: ${d.reason}`)
  if (typeof d.permission === 'string') parts.push(`permission: ${d.permission}`)
  if (typeof d.role === 'string') parts.push(`role: ${d.role}`)
  if (typeof d.code === 'string') parts.push(`code: ${d.code}`)
  if (typeof d.username === 'string') parts.push(`username: ${d.username}`)
  for (const k of names) if (typeof d[k] === 'string') parts.push(`${k}: ${d[k]}`)
  if (typeof d.method === 'string') parts.push(`${d.method} ${String(d.path ?? '')}`)
  return parts.join(' · ') || '—'
}

export function AuditPage() {
  const tz = useDisplayTimezone()
  const { get, page, set, goTo } = useListParams()
  const q = get('q'), from = get('from'), to = get('to')
  const [search, setSearch] = useSearchText(q, v => set({ q: v }))
  const top = useRef<HTMLDivElement>(null)
  const badRange = !!from && !!to && to < from
  // The screen shows "User disabled" for users.disable, so that text has to find it.
  const codes = q ? Object.keys(actions).filter(a => actions[a]!.toLowerCase().includes(q.toLowerCase())) : []
  const filters = { q: q || undefined, from: from || undefined, to: to || undefined, limit: String(PAGE_SIZE), page: String(page), actions: codes }
  const audit = useQuery({
    queryKey: ['audit', filters],
    queryFn: async () => ({ ...await api.audit(filters), page }),
    placeholderData: keepPreviousData,
    enabled: !badRange
  })
  const rows = audit.data?.items ?? []
  const total = audit.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  // The address is old, or a filter in it matches fewer events now.
  const beyond = !!audit.data && !audit.isPlaceholderData && page > lastPage
  useEffect(() => { if (beyond) goTo(lastPage, true) }, [beyond, lastPage, goTo])
  const filtered = !!(search || from || to)

  return <>
    <div className="page-header">
      <div><h1>Audit Log</h1><p><span>Sign-ins, changes, and denied access, newest first. Records cannot be modified or deleted by the application.</span></p></div>
      <div className="form-actions"><Button variant="outline" onClick={() => void audit.refetch()} disabled={audit.isFetching || badRange}>Refresh</Button></div>
    </div>
    <div ref={top} className="scroll-anchor"><Section title="Events">
      <form className="filter-bar audit-filters" role="search" aria-label="Search and filter events" onSubmit={e => e.preventDefault()}>
        <Field label="Search events" placeholder="Actor, action, IP address, or name" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <Field label="From" type="date" value={from} max={to || undefined} onChange={e => set({ from: e.target.value })} />
        <Field label="To" type="date" value={to} min={from || undefined} onChange={e => set({ to: e.target.value })} />
        <Button type="button" variant="outline" disabled={!filtered} onClick={() => { setSearch(''); set({ q: '', from: '', to: '' }) }}>Clear filters</Button>
      </form>
      {badRange ? <p className="empty" role="alert">End date is before the start date.</p>
        : <QueryState query={audit} what="audit log" isEmpty={!!audit.data && total === 0} emptyText={filtered ? 'No events match your search or dates.' : 'No audit events in your scope yet.'}>
          <Table aria-label="Audit trail" aria-busy={audit.isPlaceholderData}>
            <TableHeader><TableRow>
              <TableHead>Time</TableHead><TableHead>Actor</TableHead><TableHead>Action</TableHead><TableHead>Result</TableHead><TableHead>Details</TableHead><TableHead>IP</TableHead>
            </TableRow></TableHeader>
            <TableBody className={audit.isPlaceholderData ? 'stale-rows' : undefined}>{rows.map(e => <TableRow key={e.id}>
              <TableCell className="nowrap">{formatTime(e.occurred_at, tz)}</TableCell>
              <TableCell>{e.actor_username ?? '—'}</TableCell>
              <TableCell title={e.action}>{actions[e.action] ?? e.action}</TableCell>
              <TableCell><Status tone={results[e.result].tone}>{results[e.result].label}</Status></TableCell>
              <TableCell className="audit-detail">{detailText(e)}</TableCell>
              <TableCell className="nowrap">{e.ip ?? '—'}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
          <Pager label="Pages of audit events" noun={['event', 'events']} page={Math.min(audit.data?.page ?? 1, lastPage)} size={PAGE_SIZE} total={total}
            onPage={n => { goTo(n); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />
        </QueryState>}
    </Section></div>
  </>
}
