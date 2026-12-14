import { Box, HardDrive, Network, Plug, Server, type LucideIcon } from 'lucide-react'
import type { ElevationPlacement, Rack, Reservation } from '@/api/client'
import { GEOMETRY, drawingHeight, layoutLane, placementLabel, placementText, truncate, type Lane, type Numbering } from './elevation'

interface Props {
  rack: Pick<Rack, 'height_u' | 'numbering' | 'name' | 'code'>
  placements: ElevationPlacement[]
  reservations: Reservation[]
  lane: Lane
  onSelect: (placement: ElevationPlacement) => void
  selectedId?: string | null
  /** Pixels available; the drawing is made at this width so text keeps its size. */
  width?: number
  rowHeight?: number
}

const categoryIcon: Record<string, LucideIcon> = { server: Server, switch: Network, storage: HardDrive, pdu: Plug }
const bodyX = 30
const ICON = 11

/**
 * One rack face as an SVG. It scales to its container, so it never forces
 * horizontal page scroll at 375px. Every placement is a focusable button;
 * Enter or Space selects it.
 */
export function RackElevationSvg({ rack, placements, reservations, lane, onSelect, selectedId = null, width = GEOMETRY.width, rowHeight = GEOMETRY.rowHeight }: Props) {
  const bodyW = width - bodyX - 2
  const chars = (used: number) => Math.max(4, Math.floor((bodyW - used) / 6.4))
  const layout = layoutLane({ height_u: rack.height_u, numbering: rack.numbering as Numbering }, placements, reservations, lane, rowHeight)
  const laneName = lane === 'front' ? 'depan' : 'belakang'
  const total = drawingHeight(rack.height_u, rowHeight)
  return <svg className="elev" viewBox={`0 0 ${width} ${total}`} role="group" aria-label={`Elevasi rack ${rack.code} sisi ${laneName}`}>
    <rect className="elev-frame" x={bodyX - 1} y={GEOMETRY.padding - 1} width={bodyW + 2} height={rack.height_u * rowHeight + 2} rx={3} />
    {layout.rows.map(r => <g key={r.u} aria-hidden="true">
      <text className="elev-u" x={bodyX - 7} y={r.y + rowHeight / 2} textAnchor="end" dominantBaseline="central">{r.u}</text>
      <rect className={`elev-slot elev-slot-${r.state}`} x={bodyX} y={r.y} width={bodyW} height={rowHeight} />
    </g>)}
    {layout.ghosts.map(g => <g key={g.item.placement_id} aria-hidden="true">
      <rect className="elev-ghost" x={bodyX + 2} y={g.y + 1.5} width={bodyW - 4} height={g.height - 3} rx={2} />
      <text className="elev-ghost-text" x={bodyX + 8} y={g.y + g.height / 2} dominantBaseline="central">{truncate(`Sisi ${lane === "front" ? "belakang" : "depan"}: ${g.item.device_name}`, chars(16))}</text>
    </g>)}
    {layout.reservations.map(r => <g key={r.item.id} aria-label={`Dipesan, U${r.item.start_u} tinggi ${r.item.height_u}, ${r.item.reason}`} role="img">
      <rect className="elev-reserved" x={bodyX + 1} y={r.y + 1} width={bodyW - 2} height={r.height - 2} rx={2} />
      <text className="elev-reserved-text" x={bodyX + 8} y={r.y + r.height / 2} dominantBaseline="central">{truncate(`Dipesan: ${r.item.reason}`, chars(16))}</text>
    </g>)}
    {layout.devices.map(d => {
      const tag = d.fullDepth ? '' : lane === 'front' ? 'Depan' : 'Belakang'
      const t = placementText(d.item, chars(tag ? 92 : 46))
      const Icon = categoryIcon[d.item.category] ?? Box
      const mid = d.y + d.height / 2
      const selected = d.item.device_id === selectedId
      return <g key={d.item.placement_id} className={selected ? 'elev-item elev-item-selected' : 'elev-item'} role="button" tabIndex={0} aria-label={placementLabel(d.item)} aria-pressed={selected}
        onClick={() => onSelect(d.item)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(d.item) } }}>
        <title>{placementLabel(d.item)}</title>
        <rect className={d.fullDepth ? 'elev-device elev-device-full' : 'elev-device'} x={bodyX + 1} y={d.y + 1} width={bodyW - 2} height={d.height - 2} rx={2} />
        <Icon className="elev-icon" size={ICON} x={bodyX + 7} y={mid - ICON / 2} aria-hidden="true" />
        <text className="elev-device-title" x={bodyX + 24} y={t.sub ? mid - 6.5 : mid} dominantBaseline="central">{t.title}</text>
        {t.sub && <text className="elev-device-sub" x={bodyX + 24} y={mid + 7} dominantBaseline="central">{t.sub}</text>}
        {tag && <text className="elev-lane-tag" x={bodyX + bodyW - 20} y={mid} textAnchor="end" dominantBaseline="central">{tag}</text>}
        <circle className={`elev-dot elev-dot-${d.item.lifecycle}`} cx={bodyX + bodyW - 10} cy={mid} r={3} />
      </g>
    })}
  </svg>
}
