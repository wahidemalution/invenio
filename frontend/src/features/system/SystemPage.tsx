import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type SystemStatus, type TestNotification } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { NONE, orNone, QueryState, usePermission } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { ageText, backupView, channelLabel, channelView, dayText, errorCodeText, formatBytes, roleLabel, storageView, volumeLabel } from './system'

const REFRESH_MS = 15_000

function Summary({ s, now }: { s: SystemStatus; now: number }) {
  const b = backupView(s, now)
  const db = s.storage.find(v => v.volume === 'database')
  const dv = db && storageView(db, now)
  const alive = s.processes.filter(p => p.alive)
  const missing = (['collector', 'worker'] as const).filter(r => !alive.some(p => p.role === r))
  const on = s.channels.filter(c => c.enabled)
  return <Card className="stats" role="group" aria-label="System summary">
    <div className="stat"><span className="stat-label">Latest backup</span><strong className="stat-text">{b.age}</strong><Status tone={b.tone}>{b.label}</Status></div>
    <div className="stat"><span className="stat-label">Database disk free</span><strong>{dv ? `${dv.freePct}%` : NONE}</strong>
      {db && dv ? <><Status tone={dv.tone}>{dv.label}</Status><span className="stat-foot">{formatBytes(db.free_bytes)} of {formatBytes(db.total_bytes)}</span></> : <span className="stat-foot">Not measured yet</span>}</div>
    <div className="stat"><span className="stat-label">Running processes</span><strong>{alive.length}</strong>
      {missing.length === 0 ? <Status tone="healthy">Collector and worker running</Status> : <Status tone="critical">{missing.map(r => roleLabel[r]).join(' and ')} not running</Status>}</div>
    <div className="stat"><span className="stat-label">Outbound notifications</span><strong className="stat-text">{on.length ? on.map(c => channelLabel[c.channel]).join(', ') : 'Disabled'}</strong>
      <span className="stat-foot">{on.length ? 'Alerts are sent outside the application' : 'Alerts are visible only in this application'}</span></div>
  </Card>
}

function Backups({ s, tz }: { s: SystemStatus; tz: string }) {
  if (!s.backups.length) return <p className="empty">No backup yet. The backup container creates the first one a few minutes after it starts.</p>
  return <div className="table-scroll"><Table aria-label="Backup history">
    <TableHeader><TableRow><TableHead>Started</TableHead><TableHead>Result</TableHead><TableHead>Size</TableHead><TableHead>File</TableHead></TableRow></TableHeader>
    <TableBody>{s.backups.map(b => <TableRow key={b.started_at}>
      <TableCell>{formatTime(b.started_at, tz)}</TableCell>
      <TableCell>{b.status === 'ok' ? <Status tone="healthy">Succeeded</Status> : b.status === 'running' ? <Status>Running</Status>
        : <><Status tone="critical">Failed</Status>{b.error_code && <p className="field-hint">{errorCodeText(b.error_code)}</p>}</>}</TableCell>
      <TableCell>{b.size_bytes === null ? NONE : formatBytes(b.size_bytes)}</TableCell>
      <TableCell>{b.file_name ? <code>{b.file_name}</code> : NONE}{b.removed && <p className="field-hint">Removed after retention expired</p>}</TableCell>
    </TableRow>)}</TableBody>
  </Table></div>
}

const POLL_MS = 1000
const POLL_TRIES = 40

/** Queues a test and waits for the worker's answer. */
async function sendTest(channel: TestNotification['channel']): Promise<TestNotification> {
  let t = await api.testNotification(channel)
  for (let i = 0; t.status === 'pending' && i < POLL_TRIES; i++) {
    await new Promise(r => setTimeout(r, POLL_MS))
    t = await api.getTestNotification(t.id)
  }
  return t
}

function ChannelRow({ c, tz, canTest }: { c: SystemStatus['channels'][number]; tz: string; canTest: boolean }) {
  const client = useQueryClient()
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const test = useMutation({
    mutationFn: () => sendTest(c.channel),
    onMutate: () => setResult(null),
    onSuccess: t => setResult(t.status === 'sent' ? { ok: true, text: 'Test message sent.' }
      : t.status === 'pending' ? { ok: false, text: 'Not sent yet. Check that the worker is running.' }
        : { ok: false, text: `Failed: ${t.last_error ? errorCodeText(t.last_error) : 'channel disabled'}.` }),
    onError: e => setResult({ ok: false, text: e instanceof ApiError ? errorText(e) : 'Test message failed to send.' }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['system-status'] })
  })
  const v = channelView(c)
  return <TableRow>
    <TableCell>{channelLabel[c.channel]}</TableCell>
    <TableCell><Status tone={v.tone}>{v.label}</Status>{v.tone === 'critical' && c.last_error && <p className="field-hint">{errorCodeText(c.last_error)}</p>}</TableCell>
    <TableCell className="wrap">{orNone(c.target)}</TableCell>
    <TableCell>{c.enabled ? c.min_severity === 'critical' ? 'Critical only' : 'Warning and critical' : NONE}</TableCell>
    <TableCell>{formatTime(c.last_success_at, tz)}{c.pending > 0 && <p className="field-hint">{c.pending} pending delivery</p>}</TableCell>
    <TableCell>{canTest && c.enabled && <Button variant="outline" size="sm" disabled={test.isPending} onClick={() => test.mutate()} aria-label={`Send test message via ${channelLabel[c.channel]}`}>{test.isPending ? 'Sending…' : 'Send test message'}</Button>}
      {result && <p className={result.ok ? 'field-hint' : 'form-error'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}</TableCell>
  </TableRow>
}

/** Administration → System: the platform's own health (ADR-0013). */
export function SystemPage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const status = useQuery({ queryKey: ['system-status'], queryFn: () => api.systemStatus(), refetchInterval: REFRESH_MS })
  const s = status.data
  const now = status.dataUpdatedAt
  return <>
    <div className="page-header"><div><h1>System</h1><p><span>Backups, disk space, processes, and notifications of this application itself.</span></p></div></div>
    <QueryState query={status} what="system status" isEmpty={false} emptyText="">
      {s && <>
        <Summary s={s} now={now} />
        <div className="stack">
          <Section title="Backup" detail="Backups are created automatically and encrypted. Store the decryption key and a copy of the backup off this server."><Backups s={s} tz={tz} /></Section>
          <Section title="Notifications" detail="Destinations are configured in server configuration files, not on this page.">
            {s.channels.length === 0 ? <p className="empty">The worker has not reported any notification channels yet.</p> : <div className="table-scroll"><Table aria-label="Notification channels">
              <TableHeader><TableRow><TableHead>Channel</TableHead><TableHead>Status</TableHead><TableHead>Destination</TableHead><TableHead>Minimum severity</TableHead><TableHead>Last sent</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
              <TableBody>{s.channels.map(c => <ChannelRow key={c.channel} c={c} tz={tz} canTest={perm.global('system.manage')} />)}</TableBody>
            </Table></div>}
          </Section>
          <Section title="Processes" detail={s.polls_overdue === 0 ? 'No overdue polls.' : `${s.polls_overdue} overdue ${s.polls_overdue === 1 ? 'poll' : 'polls'}, maximum delay ${Math.round(s.poll_lag_seconds)} ${Math.round(s.poll_lag_seconds) === 1 ? 'second' : 'seconds'}.`}>
            {s.processes.length === 0 ? <p className="empty">No process heartbeat in the last 24 hours.</p> : <div className="table-scroll"><Table aria-label="Processes">
              <TableHeader><TableRow><TableHead>Process</TableHead><TableHead>Status</TableHead><TableHead>Running since</TableHead><TableHead>Last heartbeat</TableHead><TableHead>Name</TableHead></TableRow></TableHeader>
              <TableBody>{s.processes.map(p => <TableRow key={p.owner}>
                <TableCell>{roleLabel[p.role]}</TableCell>
                <TableCell>{p.alive ? <Status tone="healthy">Running</Status> : <Status tone="unknown">Stopped</Status>}</TableCell>
                <TableCell>{formatTime(p.started_at, tz)}</TableCell>
                <TableCell>{ageText(now - Date.parse(p.last_seen_at))}</TableCell>
                <TableCell><code>{p.owner}</code></TableCell>
              </TableRow>)}</TableBody>
            </Table></div>}
          </Section>
          <Section title="Data storage">
            <div className="section-body"><dl className="facts system-facts">
              <div><dt>Database size</dt><dd>{formatBytes(s.database_bytes)}</dd></div>
              {s.storage.map(v => { const x = storageView(v, now); return <div key={v.volume}><dt>{volumeLabel[v.volume]}</dt><dd>{formatBytes(v.free_bytes)} free of {formatBytes(v.total_bytes)} <Status tone={x.tone}>{x.label}</Status></dd></div> })}
              <div><dt>Today's and tomorrow's data partitions</dt><dd>{s.samples.today_ready && s.samples.tomorrow_ready ? <Status tone="healthy">Ready</Status> : <Status tone="critical">Not ready</Status>}</dd></div>
              <div><dt>Oldest raw data</dt><dd>{s.samples.oldest_day ? dayText(s.samples.oldest_day) : NONE}</dd></div>
              <div><dt>Last alert evaluation</dt><dd>{s.alerts_checked_at ? ageText(now - Date.parse(s.alerts_checked_at)) : NONE}</dd></div>
              <div><dt>Database schema version</dt><dd>{s.schema_version}</dd></div>
            </dl></div>
          </Section>
        </div>
      </>}
    </QueryState>
  </>
}
