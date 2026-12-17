import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Bell, PanelsTopLeft, RefreshCw, Server, Zap, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { api, ApiError, type Overview, type ReadyResponse } from '@/api/client'
import { AlertTable } from '@/features/alerts/AlertTable'
import { EvaluatorNotice } from '@/features/alerts/EvaluatorNotice'
import { SelectField } from '@/components/form/Controls'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { healthView, MONITOR_REFRESH_MS, NONE } from '@/features/monitoring/monitoring'
import { ampsText, readText, wattsText } from '@/features/power/power'
import { AmpsHistory } from './AmpsHistory'
import { RackAmps } from './RackAmps'
import { formatTime, useDisplayTimezone } from '@/lib/time'

const readinessLabel: Record<ReadyResponse['database'], string> = {
  ok: 'Connected',
  unavailable: 'Disconnected',
  schema_unknown: 'Schema unknown',
  schema_outdated: 'Migration required'
}

function SystemStatus() {
  const ready = useQuery({ queryKey: ['health', 'ready'], queryFn: ({ signal }) => api.ready(signal), refetchInterval: 30_000 })
  const meta = useQuery({ queryKey: ['meta'], queryFn: ({ signal }) => api.meta(signal) })

  let body
  if (ready.isPending || meta.isPending) {
    body = <div className="empty" role="status">Checking system status…</div>
  } else if (ready.isError || meta.isError) {
    const err = (ready.error ?? meta.error) as ApiError | Error
    body = <div className="empty system-error" role="alert">
      <p>System status could not be loaded. {err.message}</p>
      <Button variant="outline" size="sm" onClick={() => { void ready.refetch(); void meta.refetch() }}><RefreshCw />Try again</Button>
    </div>
  } else {
    const r = ready.data
    const m = meta.data
    body = <Table aria-label="System status">
      <TableBody>
        <TableRow><TableCell>API</TableCell><TableCell><Status tone="healthy">Responding</Status></TableCell></TableRow>
        <TableRow><TableCell>Database</TableCell><TableCell>
          <Status tone={r.database === 'ok' ? 'healthy' : 'critical'}>{readinessLabel[r.database]}</Status>
        </TableCell></TableRow>
        <TableRow><TableCell>Schema version</TableCell><TableCell><span className="mono">{r.schema_version} / {r.expected_schema_version}</span></TableCell></TableRow>
        <TableRow><TableCell>Application version</TableCell><TableCell><span className="mono">{m.app_version}</span></TableCell></TableRow>
        <TableRow><TableCell>Server time</TableCell><TableCell><span className="mono">{formatTime(m.server_time, m.display_timezone)}</span></TableCell></TableRow>
      </TableBody>
    </Table>
  }
  return <Section title="System status" detail="Read directly from /health/ready and /api/v1/meta">{body}</Section>
}

function Stat({ label, icon: Icon, to, value, foot }: { label: string; icon: LucideIcon; to: string; value: string; foot: string }) {
  return <Link className="stat" to={to}>
    <span className="stat-label"><Icon />{label}</span>
    <strong>{value}</strong>
    <span className="stat-foot">{foot}</span>
  </Link>
}

const healthRows: { key: keyof Overview['health']; tone: string; label: string }[] = [
  { key: 'ok', tone: 'healthy', label: 'Healthy' }, { key: 'warning', tone: 'warning', label: 'Warning' }, { key: 'critical', tone: 'critical', label: 'Critical' },
  { key: 'stale', tone: 'unknown', label: 'Stale' }, { key: 'unknown', tone: 'unknown', label: 'Unknown' }
]

function HealthPanel({ health }: { health: Overview['health'] }) {
  const total = healthRows.reduce((n, r) => n + health[r.key], 0)
  if (total === 0) return <p className="empty">No monitored devices yet.</p>
  return <CardContent className="health-content">
    <div className="health-meter" aria-hidden="true">{healthRows.filter(r => health[r.key] > 0).map(r => <span key={r.key} className={r.tone} style={{ flexGrow: health[r.key] }} />)}</div>
    <ul className="health-rows">{healthRows.map(r => <li key={r.key}><span><i className={r.tone} />{r.label}</span><strong>{health[r.key]}</strong></li>)}</ul>
    <p className="health-note">{total} monitored {total === 1 ? 'device' : 'devices'}</p>
  </CardContent>
}

function ActivityPanel({ siteId }: { siteId?: string }) {
  const tz = useDisplayTimezone()
  const events = useQuery({ queryKey: ['monitoring-events', 'overview', siteId ?? ''], queryFn: () => api.monitoringEvents({ site_id: siteId, limit: '5' }), refetchInterval: MONITOR_REFRESH_MS })
  return <Section title="Recent activity" detail="Latest entries from BMC logs" to="/monitoring/events" action="Event log">
    <QueryState query={events} what="activity" isEmpty={events.data?.items.length === 0} emptyText="No events from monitored BMCs yet.">
      <div className="table-scroll"><Table aria-label="Recent activity">
        <TableHeader><TableRow><TableHead>Activity</TableHead><TableHead>Severity</TableHead><TableHead>Time</TableHead></TableRow></TableHeader>
        <TableBody>{events.data?.items.map(e => {
          const s = healthView(e.severity)
          return <TableRow key={e.id}>
            <TableCell className="wrap"><strong>{e.message}</strong><Link className="row-note device-link" to={`/infrastructure/devices/${e.device_id}`}>{e.device_name}</Link></TableCell>
            <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
            <TableCell>{formatTime(e.occurred_at, tz)}</TableCell>
          </TableRow>
        })}</TableBody>
      </Table></div>
    </QueryState>
  </Section>
}

/** First page after login: what needs attention now, across the sites this user can see. */
export function OverviewPage() {
  const perm = usePermission()
  const navigate = useNavigate()
  const monitor = perm.can('monitoring.read')
  const inventory = perm.can('inventory.read')
  const sites = useSites()
  const [chosen, setChosen] = useState('')
  const site = chosen || undefined
  const siteOptions = (sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const overview = useQuery({ queryKey: site ? ['overview', site] : ['overview'], queryFn: () => api.overview({ site_id: site }), enabled: monitor, refetchInterval: MONITOR_REFRESH_MS })
  const alerts = useQuery({ queryKey: ['alerts', 'overview', chosen], queryFn: () => api.alerts({ status: 'active', limit: '5', site_id: site }), enabled: monitor, refetchInterval: MONITOR_REFRESH_MS })
  const racks = useQuery({ queryKey: ['racks', 'overview', chosen], queryFn: () => fetchAll(c => api.racks({ site_id: site }, c)), enabled: inventory })
  const prefixes = useQuery({ queryKey: ['prefixes', 'overview', chosen], queryFn: () => api.prefixes({ site_id: site }), enabled: inventory })
  const o = overview.data
  const used = racks.data?.reduce((n, r) => n + r.used_u, 0) ?? 0
  const height = racks.data?.reduce((n, r) => n + r.height_u, 0) ?? 0
  const fullest = (racks.data ?? []).toSorted((a, b) => b.used_u / b.height_u - a.used_u / a.height_u).slice(0, 4)
  const waiting = (q: { isError: boolean }, allowed: boolean) => !allowed ? 'Access denied' : q.isError ? 'Could not be loaded' : 'Loading…'
  return <>
    <div className="page-header">
      <div><h1>Infrastructure overview</h1><p><span>{site ? 'Latest status for the selected site.' : 'Latest status across all sites you can access.'}</span></p></div>
      {siteOptions.length > 1 && <div className="page-filter"><SelectField label="Site" value={chosen} onChange={e => setChosen(e.target.value)} options={siteOptions} placeholder="All sites" /></div>}
    </div>
    {monitor && <EvaluatorNotice />}
    <Card className="stats" aria-label="Key metrics">
      <Stat label="Active servers" icon={Server} to="/infrastructure/devices" value={o ? String(o.power.total) : NONE} foot={o ? `${o.power.monitored} monitored` : waiting(overview, monitor)} />
      <Stat label="Active alerts" icon={Bell} to="/monitoring/alerts" value={o ? String(o.alerts.critical + o.alerts.warning) : NONE}
        foot={o ? `${o.alerts.critical} critical · ${o.alerts.warning} ${o.alerts.warning === 1 ? 'warning' : 'warnings'}` : waiting(overview, monitor)} />
      <Stat label="Rack occupancy" icon={PanelsTopLeft} to="/infrastructure/racks" value={height > 0 ? `${Math.round(used / height * 100)}%` : NONE}
        foot={racks.data ? (height > 0 ? `${used} / ${height} U · ${racks.data.length} ${racks.data.length === 1 ? 'rack' : 'racks'}` : 'No racks yet') : waiting(racks, inventory)} />
      <Stat label="Monitored current" icon={Zap} to="/infrastructure/racks" value={o ? ampsText(o.power.amps) : NONE} foot={o ? `${readText(o.power)} · ${wattsText(o.power.watts)}` : waiting(overview, monitor)} />
    </Card>
    <div className="dashboard-grid">
      <div className="dashboard-stack">
        {monitor && <RackAmps siteId={site} />}
        {monitor && <AmpsHistory key={chosen} siteId={site} />}
        {monitor && <Section title="Active alerts" detail="Open and acknowledged incidents" to="/monitoring/alerts" action="All alerts">
          <QueryState query={alerts} what="alerts" isEmpty={alerts.data?.items.length === 0} emptyText="No active alerts.">
            {alerts.data && <AlertTable items={alerts.data.items} onOpen={id => void navigate(`/monitoring/alerts?alert=${id}`)} />}
          </QueryState>
        </Section>}
        {monitor && <ActivityPanel siteId={site} />}
      </div>
      <div className="dashboard-stack">
        {monitor && <Section title="Host health" detail="Overall status reported by BMCs" to="/monitoring/health" action="Details">
          <QueryState query={overview} what="health" isEmpty={false} emptyText="">{o && <HealthPanel health={o.health} />}</QueryState>
        </Section>}
        {inventory && <Section title="Rack capacity" detail="Most occupied racks" to="/infrastructure/racks" action="All racks">
          <QueryState query={racks} what="racks" isEmpty={racks.data?.length === 0} emptyText="No racks yet.">
            <CardContent className="rack-content">{fullest.map(r => <Link className="rack-row" key={r.id} to={`/infrastructure/racks/${r.id}`}>
              <span className="rack-name"><strong className="mono">{r.code}</strong><small>{r.room_name}</small></span>
              <span className="rack-usage"><span className="mono">{r.used_u} / {r.height_u} U</span><span className="rack-meter" aria-hidden="true">
                <i className={r.used_u / r.height_u >= 0.9 ? 'warning' : undefined} style={{ width: `${r.used_u / r.height_u * 100}%` }} />
              </span></span>
            </Link>)}</CardContent>
          </QueryState>
        </Section>}
        {inventory && <Section title="IP prefixes" to="/ipam/prefixes" action="View prefixes">
          <QueryState query={prefixes} what="prefixes" isEmpty={prefixes.data?.items.length === 0} emptyText="No prefixes yet.">
            <div className="table-scroll"><Table aria-label="IP prefixes">
              <TableHeader><TableRow><TableHead>Prefix</TableHead><TableHead>Site</TableHead><TableHead>Recorded addresses</TableHead></TableRow></TableHeader>
              <TableBody>{prefixes.data?.items.filter(p => p.parent_id === null).slice(0, 5).map(p => <TableRow key={p.id}>
                <TableCell className="mono">{p.network}</TableCell><TableCell className="mono">{p.site_code ?? 'Global'}</TableCell><TableCell className="mono">{p.address_count}</TableCell>
              </TableRow>)}</TableBody>
            </Table></div>
          </QueryState>
        </Section>}
        <SystemStatus />
      </div>
    </div>
  </>
}
