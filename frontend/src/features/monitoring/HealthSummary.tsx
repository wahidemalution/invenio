import { Link } from 'react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, Cpu, Fan, HardDrive, Layers, MemoryStick, Plug, type LucideIcon } from 'lucide-react'
import type { ComponentGroups, DeviceMonitoring, HardwareComponent } from '@/api/client'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { connectivityView } from '@/features/bmc/bmc'
import { QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { categoryLabel, completenessLabel, formatReading, freshnessView, groupLabel, healthView, needsAttention, NONE, pollErrorText, powerView } from './monitoring'

const icons: Record<string, LucideIcon> = { processor: Cpu, memory: MemoryStick, drive: HardDrive, volume: Layers, psu: Plug, fan: Fan }
const SHOWN = 5

export const componentsLink = (category: string) => `?tab=health&view=components&category=${encodeURIComponent(category)}`

function Problems({ items }: { items: HardwareComponent[] }) {
  if (!items.length) return null
  const order = (c: HardwareComponent) => c.health === 'critical' ? 0 : c.health === 'warning' ? 1 : 2
  const sorted = items.toSorted((a, b) => order(a) - order(b))
  return <Section title="Requires attention" detail="Components reported with issues in the last reading.">
    <ul className="state-rows problem-rows" aria-label="Requires attention">
      {sorted.slice(0, SHOWN).map(c => {
        const h = healthView(c.health)
        return <li key={c.id}><Link className="device-link" to={componentsLink(c.category)}>{categoryLabel[c.category] ?? c.category} · <span className="mono">{c.slot_key}</span></Link>
          <span className="form-actions">{c.suspected_missing && <Status tone="warning">Suspected missing</Status>}{c.health !== 'ok' && <Status tone={h.tone}>{h.label}</Status>}</span></li>
      })}
    </ul>
    {sorted.length > SHOWN && <p className="rack-foot">{sorted.length - SHOWN} more {sorted.length - SHOWN === 1 ? 'component has' : 'components have'} issues. Open the group below.</p>}
  </Section>
}

function Hardware({ comps }: { comps: UseQueryResult<ComponentGroups> }) {
  const tz = useDisplayTimezone()
  const data = comps.data
  return <Section title="Hardware" detail={data?.observed_at ? `Observed ${formatTime(data.observed_at, tz)}` : undefined}>
    <QueryState query={comps} what="components" isEmpty={!data?.groups.length} emptyText="No component inventory from the BMC yet.">
      <ul className="hardware-list" aria-label="Hardware">{data?.groups.map(g => {
        const Icon = icons[g.category] ?? Layers
        const h = healthView(g.worst_health)
        const bad = g.items.filter(needsAttention).length
        return <li key={g.category}><Link to={componentsLink(g.category)}>
          <Icon aria-hidden="true" /><strong>{categoryLabel[g.category] ?? g.category}</strong>
          <span className="muted">{g.items.length} {g.items.length === 1 ? 'component' : 'components'}{bad > 0 && `, ${bad} ${bad === 1 ? 'requires' : 'require'} attention`}</span>
          <Status tone={h.tone}>{h.label}</Status><ChevronRight aria-hidden="true" />
        </Link></li>
      })}</ul>
    </QueryState>
  </Section>
}

function Groups({ m }: { m: DeviceMonitoring }) {
  const tz = useDisplayTimezone()
  return <Section title="Reading coverage" detail="The collector's latest result for each data group.">
    <div className="table-scroll"><Table aria-label="Monitoring groups">
      <TableHeader><TableRow><TableHead>Group</TableHead><TableHead>Freshness</TableHead><TableHead>Last result</TableHead><TableHead>Last successful read</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
      <TableBody>{m.groups.map(g => {
        const fr = freshnessView(g.freshness)
        return <TableRow key={g.group}>
          <TableCell>{groupLabel[g.group]}</TableCell>
          <TableCell><Status tone={fr.tone}>{fr.label}</Status></TableCell>
          <TableCell>{g.completeness ? completenessLabel[g.completeness] : NONE}</TableCell>
          <TableCell>{formatTime(g.last_success_at, tz)}</TableCell>
          <TableCell className="wrap">{g.error_code ? (pollErrorText[g.error_code] ?? g.error_code) : NONE}</TableCell>
        </TableRow>
      })}</TableBody>
    </Table></div>
  </Section>
}

function Host({ m }: { m: DeviceMonitoring }) {
  const tz = useDisplayTimezone()
  const pw = powerView(m.host.power)
  const hl = healthView(m.host.health)
  const conn = connectivityView(m.connectivity)
  const fr = freshnessView(m.host.freshness)
  return <Section title="Host status" detail="Host power, health, and BMC connectivity are independent.">
    <div className="section-body"><Facts label="Device status">
      <Fact label="Host power">{m.host.power ? <Status tone={pw.tone}>{pw.label}</Status> : NONE}</Fact>
      <Fact label="Host health">{m.host.health ? <Status tone={hl.tone}>{hl.label}</Status> : NONE}</Fact>
      <Fact label="BMC connection">{m.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</Fact>
      <Fact label="Data freshness"><Status tone={fr.tone}>{fr.label}</Status></Fact>
      <Fact label="Observed" wide>{formatTime(m.host.observed_at, tz)}</Fact>
    </Facts></div>
  </Section>
}

function PowerThermal({ m }: { m: DeviceMonitoring }) {
  const value = (r: DeviceMonitoring['readings'][number] | undefined) => r ? formatReading(r.value, r.unit) : NONE
  const total = (key: string) => value(m.readings.find(r => r.key === key && r.scope === ''))
  const temp = (role: string) => value(m.readings.find(r => r.key === 'temperature_c' && r.role === role))
  return <Section title="Power and temperature" to="?tab=health&view=sensors" action="View sensors and trends">
    <div className="section-body"><dl className="metric-summary snapshot">
      <div><dt>Current</dt><dd>{total('current_a')}</dd></div>
      <div><dt>Power</dt><dd>{total('power_consumed_w')}</dd></div>
      <div><dt>Inlet air</dt><dd>{temp('inlet')}</dd></div>
      <div><dt>Exhaust air</dt><dd>{temp('exhaust')}</dd></div>
    </dl></div>
  </Section>
}

export function HealthSummary({ m, comps }: { m: DeviceMonitoring; comps: UseQueryResult<ComponentGroups> }) {
  return <>
    <Problems items={comps.data?.groups.flatMap(g => g.items).filter(needsAttention) ?? []} />
    <div className="device-grid">
      <div className="device-stack"><Hardware comps={comps} /><Groups m={m} /></div>
      <div className="device-stack">
        <Host m={m} />
        <PowerThermal m={m} />
        <Section title="Event log" to="?tab=health&view=events" action="View events and history">
          <p className="section-body field-hint">Older BMC log events do not mean a fault is still active. See Host status and Hardware for the current condition.</p>
        </Section>
      </div>
    </div>
  </>
}
