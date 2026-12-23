import { useInfiniteQuery } from '@tanstack/react-query'
import { api, type AuditEvent } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'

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

function detailText(e: AuditEvent) {
  const d = e.details as Record<string, unknown>
  const parts: string[] = []
  if (typeof d.reason === 'string') parts.push(`reason: ${d.reason}`)
  if (typeof d.permission === 'string') parts.push(`permission: ${d.permission}`)
  if (typeof d.role === 'string') parts.push(`role: ${d.role}`)
  if (typeof d.code === 'string') parts.push(`code: ${d.code}`)
  if (typeof d.username === 'string') parts.push(`username: ${d.username}`)
  if (typeof d.method === 'string') parts.push(`${d.method} ${String(d.path ?? '')}`)
  return parts.join(' · ') || '—'
}

export function AuditPage() {
  const tz = useDisplayTimezone()
  const audit = useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam }) => api.audit(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = audit.data?.pages.flatMap(p => p.items) ?? []

  let body
  if (audit.isPending) body = <p className="empty" role="status">Loading audit trail…</p>
  else if (audit.isError) body = <div className="empty" role="alert">{errorText(audit.error)} <Button variant="link" onClick={() => void audit.refetch()}>Try again</Button></div>
  else if (!rows.length) body = <p className="empty">No audit events in your scope yet.</p>
  else body = <>
    <Table aria-label="Audit trail">
      <TableHeader><TableRow>
        <TableHead>Time</TableHead><TableHead>Actor</TableHead><TableHead>Action</TableHead><TableHead>Result</TableHead><TableHead>Details</TableHead><TableHead>IP</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(e => <TableRow key={e.id}>
        <TableCell className="nowrap">{formatTime(e.occurred_at, tz)}</TableCell>
        <TableCell>{e.actor_username ?? '—'}</TableCell>
        <TableCell title={e.action}>{actions[e.action] ?? e.action}</TableCell>
        <TableCell><Status tone={results[e.result].tone}>{results[e.result].label}</Status></TableCell>
        <TableCell className="audit-detail">{detailText(e)}</TableCell>
        <TableCell className="nowrap">{e.ip ?? '—'}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {audit.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>
      {audit.isFetchingNextPage ? 'Loading…' : 'Load older events'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Audit Log</h1><p><span>Sign-ins, account changes, and denied access. Records cannot be modified or deleted by the application.</span></p></div>
      <Button variant="outline" onClick={() => void audit.refetch()} disabled={audit.isFetching}>Refresh</Button>
    </div>
    <Section title="Recent events">{body}</Section>
  </>
}
