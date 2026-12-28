import { ChevronRight } from 'lucide-react'
import type { PowerGroup, PowerSummary } from '@/api/client'
import { percentText } from './energy'
import { Figure, Figures } from './Figures'
import { ampsFixed, ampsText, coverageText, limitPercent, loadStatus, wattsText } from './power'

type RackRow = PowerSummary['racks'][number]

/** "22.32 A" as a figure with a smaller unit. */
const split = (text: string) => { const [value = '', unit] = text.split(' '); return { value, unit } }

/** The latest load of the scope. The history range and the table filters do not change it. */
export function LiveSummary({ group, racks, rack, onInspect }: { group: PowerGroup; racks: RackRow[]; rack?: RackRow; onInspect: () => void }) {
  const status = racks.map(r => loadStatus(r.amps, r.rated_current_a))
  const count = (...s: typeof status) => status.filter(x => s.includes(x)).length
  const over = count('over'), near = count('near'), unknown = count('no-limit', 'no-reading')
  const { amps_a: a, amps_b: b } = group
  const share = group.total > 0 ? group.amps_fresh / group.total : 0
  return <Figures label="Latest load">
    <Figure label="Total current (A+B)" {...split(ampsFixed(group.amps))}>
      <dd className="stat-foot">{a !== null || b !== null ? `A ${ampsFixed(a)} · B ${ampsFixed(b)}` : group.amps === null ? 'No server reports current' : 'A and B are not known for every server'}</dd>
      {a !== null && b !== null && a + b > 0 && <dd className="figure-split" aria-hidden="true"><i style={{ flexGrow: a }} /><i style={{ flexGrow: b }} /></dd>}
    </Figure>
    <Figure label="Power" {...split(wattsText(group.watts))}><dd className="stat-foot">{coverageText(group)}</dd></Figure>
    {rack ? <RackLimit rack={rack} /> : <Figure label="Racks at or over limit" value={unknown === racks.length ? '—' : String(over)} unit={`/ ${racks.length} ${racks.length === 1 ? 'rack' : 'racks'}`} tone={over > 0 ? 'critical' : undefined}>
      {over > 0 && <dd><button type="button" className="figure-action" onClick={onInspect}>Inspect affected racks<ChevronRight aria-hidden="true" /></button></dd>}
      <dd className="stat-foot">{[near > 0 && `${near} near limit`, over + near === 0 && unknown < racks.length && 'No measured overload', unknown > 0 && `${unknown} without a limit or reading`].filter(Boolean).join(' · ')}</dd>
    </Figure>}
    <Figure label="Servers reporting current" value={group.total > 0 ? String(group.amps_fresh) : 'N/A'} unit={group.total > 0 ? `/ ${group.total} ${group.total === 1 ? 'server' : 'servers'}` : undefined}>
      {group.total > 0 && <><dd className="stat-foot">{percentText(share)}{share < 1 && ' · partial coverage'}</dd>
        <dd className={`figure-bar${share < 1 ? ' partial' : ''}`} aria-hidden="true"><i style={{ width: `${share * 100}%` }} /></dd></>}
    </Figure>
  </Figures>
}

function RackLimit({ rack }: { rack: RackRow }) {
  const status = loadStatus(rack.amps, rack.rated_current_a)
  const known = rack.amps !== null && rack.rated_current_a !== null && status !== 'no-limit' && status !== 'no-reading'
  return <Figure label="Limit utilization" value={known ? limitPercent(rack.amps as number, rack.rated_current_a as number) : '—'}
    unit={known ? `of ${ampsText(rack.rated_current_a)}` : undefined} tone={status === 'over' ? 'critical' : undefined}>
    <dd className="stat-foot">{{ over: 'At or over limit', near: 'Near limit', normal: 'Below 80%', 'no-limit': 'No limit set', 'no-reading': 'No reading' }[status]}</dd>
  </Figure>
}
