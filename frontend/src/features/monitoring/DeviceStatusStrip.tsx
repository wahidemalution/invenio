import type { ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ComponentGroups, DeviceMonitoring } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { Card } from '@/components/ui/card'
import { connectivityView } from '@/features/bmc/bmc'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { formatReading, healthView, needsAttention, NONE, powerView } from './monitoring'

/** A word with its dot. A stale value keeps its word but loses its colour. */
function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <strong className="stat-text stat-state"><i className={tone} aria-hidden="true" />{children}</strong>
}

const serverTotal = (m: DeviceMonitoring, key: string) => m.readings.find(r => r.key === key && r.scope === '')

/** Host power, host health, BMC connection and measured current: four separate facts, each with its time. */
export function DeviceStatusStrip({ query, components, allowed }: { query: UseQueryResult<DeviceMonitoring>; components: ComponentGroups | undefined; allowed: boolean }) {
  const tz = useDisplayTimezone()
  const m = query.data
  const reason = !allowed ? 'No monitoring permission' : query.isPending ? 'Loading…' : !m ? 'Status could not be loaded' : !m.endpoint_id ? 'BMC not registered' : null
  const names = ['Host power', 'Hardware health', 'BMC connection', 'Measured current']
  if (reason || !m) return <Card className="stats" role="group" aria-label="Current status">
    {names.map(n => <div className="stat" key={n}><span className="stat-label">{n}</span><strong className="stat-text">{NONE}</strong><span className="stat-foot">{reason}</span></div>)}
  </Card>

  const stale = m.host.freshness === 'stale'
  const seen = m.host.observed_at ? `${stale ? 'Stale data, observed' : 'Observed'} ${formatTime(m.host.observed_at, tz)}` : 'Never observed'
  const power = powerView(m.host.power)
  // The host report and its parts are judged separately by the BMC; the worse one is shown, with its source.
  const bad = components?.groups.flatMap(g => g.items).filter(needsAttention) ?? []
  const worst = bad.some(c => c.health === 'critical') || m.host.health === 'critical' ? 'critical' : bad.length > 0 ? 'warning' : m.host.health
  const health = healthView(worst)
  const conn = connectivityView(m.connectivity)
  const contact = m.groups.find(g => g.group === 'state')?.last_success_at
  const amps = serverTotal(m, 'current_a')
  const watts = serverTotal(m, 'power_consumed_w')
  const inlet = m.readings.find(r => r.key === 'temperature_c' && r.role === 'inlet')
  const side = [watts && formatReading(watts.value, watts.unit), inlet && `inlet ${formatReading(inlet.value, inlet.unit)}`].filter(Boolean).join(' · ')
  // The supplies are never added up here: one unread supply would make the total too low.
  const ampsNote = amps
    ? amps.quality !== 'ok' ? 'Invalid reading' : `${amps.freshness === 'stale' ? 'Stale data, observed' : 'Observed'} ${formatTime(amps.sample_at, tz)}`
    : m.readings.some(r => r.key === 'current_a') ? 'BMC only reports per-PSU current' : 'BMC has not reported current'

  return <Card className="stats" role="group" aria-label="Current status">
    <div className="stat"><span className="stat-label">{names[0]}</span><State tone={stale ? 'unknown' : power.tone}>{power.label}</State><span className="stat-foot">{seen}</span></div>
    <div className="stat"><span className="stat-label">{names[1]}</span><State tone={stale ? 'unknown' : health.tone}>{health.label}</State>
      {bad.length > 0 && <span className="stat-foot">{bad.length} {bad.length === 1 ? 'component has' : 'components have'} issues, host reports {healthView(m.host.health).label}</span>}<span className="stat-foot">{seen}</span></div>
    <div className="stat"><span className="stat-label">{names[2]}</span><State tone={conn.tone}>{conn.label}</State>
      <span className="stat-foot">{!m.monitoring_enabled ? 'Monitoring disabled' : contact ? `Last read ${formatTime(contact, tz)}` : 'Never observed'}</span></div>
    <div className="stat"><span className="stat-label">{names[3]}</span><strong className="stat-text">{amps ? formatReading(amps.value, amps.unit) : NONE}</strong>
      {side && <span className="stat-foot">{side}</span>}<span className="stat-foot">{ampsNote}</span></div>
  </Card>
}
