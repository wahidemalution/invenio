import type { ElevationPlacement, Rack, Reservation } from '@/api/client'
import { GEOMETRY, drawingHeight, faceLabel, layoutLane, placementLabel, placementText, truncate, type Lane, type Numbering } from './elevation'

interface Props {
  rack: Pick<Rack, 'height_u' | 'numbering' | 'name' | 'code'>
  placements: ElevationPlacement[]
  reservations: Reservation[]
  lane: Lane
  onSelect: (placement: ElevationPlacement) => void
}

const { width, labelWidth, rowHeight } = GEOMETRY
const bodyX = labelWidth + 4
const bodyW = width - bodyX - 2

/**
 * One rack face as an SVG. The viewBox is fixed and the SVG scales to its
 * container, so it never forces horizontal page scroll at 375px.
 * Every placement is a focusable button; Enter or Space opens the summary.
 */
export function RackElevationSvg({ rack, placements, reservations, lane, onSelect }: Props) {
  const layout = layoutLane({ height_u: rack.height_u, numbering: rack.numbering as Numbering }, placements, reservations, lane)
  const laneName = lane === 'front' ? 'depan' : 'belakang'
  const total = drawingHeight(rack.height_u)
  return <svg className="elev" viewBox={`0 0 ${width} ${total}`} role="group" aria-label={`Elevasi rack ${rack.code} sisi ${laneName}`}>
    <rect className="elev-frame" x={bodyX - 1} y={GEOMETRY.padding - 1} width={bodyW + 2} height={rack.height_u * rowHeight + 2} rx={3} />
    {layout.rows.map(r => <g key={r.u} aria-hidden="true">
      <text className="elev-u" x={labelWidth} y={r.y + rowHeight / 2} textAnchor="end" dominantBaseline="central">{r.u}</text>
      <rect className={`elev-slot elev-slot-${r.state}`} x={bodyX} y={r.y} width={bodyW} height={rowHeight} />
    </g>)}
    {layout.ghosts.map(g => <g key={g.item.placement_id} aria-hidden="true">
      <rect className="elev-ghost" x={bodyX + 2} y={g.y + 2} width={bodyW - 4} height={g.height - 4} rx={2} />
      <text className="elev-ghost-text" x={bodyX + 8} y={g.y + g.height / 2} dominantBaseline="central">{truncate(`Sisi ${lane === "front" ? "belakang" : "depan"}: ${g.item.device_name}`, 38)}</text>
    </g>)}
    {layout.reservations.map(r => <g key={r.item.id} aria-label={`Dipesan, U${r.item.start_u} tinggi ${r.item.height_u}, ${r.item.reason}`} role="img">
      <rect className="elev-reserved" x={bodyX + 1} y={r.y + 1} width={bodyW - 2} height={r.height - 2} rx={2} />
      <text className="elev-reserved-text" x={bodyX + 8} y={r.y + r.height / 2} dominantBaseline="central">{truncate(`Dipesan: ${r.item.reason}`, 38)}</text>
    </g>)}
    {layout.devices.map(d => {
      const t = placementText(d.item)
      return <g key={d.item.placement_id} className="elev-item" role="button" tabIndex={0} aria-label={placementLabel(d.item)}
        onClick={() => onSelect(d.item)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(d.item) } }}>
        <title>{`${d.item.device_name}, ${faceLabel[d.item.face]}`}</title>
        <rect className={d.fullDepth ? 'elev-device elev-device-full' : 'elev-device'} x={bodyX + 1} y={d.y + 1} width={bodyW - 2} height={d.height - 2} rx={2} />
        <text className="elev-device-title" x={bodyX + 8} y={d.y + (t.sub ? rowHeight * 0.5 + 1 : d.height / 2)} dominantBaseline="central">{t.title}</text>
        {t.sub && <text className="elev-device-sub" x={bodyX + 8} y={d.y + rowHeight * 1.12} dominantBaseline="central">{t.sub}</text>}
        {!d.fullDepth && <text className="elev-lane-tag" x={bodyX + bodyW - 6} y={d.y + rowHeight * 0.5 + 1} textAnchor="end" dominantBaseline="central">{lane === 'front' ? 'Depan' : 'Belakang'}</text>}
      </g>
    })}
  </svg>
}
