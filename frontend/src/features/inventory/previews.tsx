import { Box } from 'lucide-react'
import type { DeviceType, ElevationPlacement, Reservation } from '@/api/client'
import { EditorPreview, PreviewCard } from '@/components/editor/SplitEditor'
import { Fact, Facts } from '@/components/layout/Facts'
import { categoryIcon } from './categoryIcon'
import { categoryLabel, drawingHeight, faceWords, GEOMETRY, layoutLane, spanRows, rowY, unitRange, type Lane, type Numbering } from './elevation'
import { decimalNumber, wholeNumber } from './forms'
import { LifecycleStatus } from './shared'

const NONE = '—'
const MAX_DRAWN_U = 8

/** Generic front panel: one row per rack unit of the real type height. No ports, no readings. */
export function HardwareSchematic({ heightU, category }: { heightU: number; category: string }) {
  const Icon = categoryIcon[category] ?? Box
  if (heightU === 0) return <>
    <div className="hw-zero" aria-hidden="true"><Icon size={14} /></div>
    <p className="hw-caption">0U: mounted outside the rack units</p>
  </>
  const drawn = Math.min(heightU, MAX_DRAWN_U)
  return <>
    <div className="hw" aria-hidden="true">
      {Array.from({ length: drawn }, (_, i) => <div key={i} className={i === 0 ? 'hw-unit hw-face' : 'hw-unit'}>
        {i === 0 && <><Icon />{categoryLabel[category] ?? category}</>}
      </div>)}
    </div>
    <p className="hw-caption">{heightU} U{heightU > MAX_DRAWN_U ? `, first ${MAX_DRAWN_U} drawn` : ''}. Schematic, not a photo.</p>
  </>
}

export interface DevicePreviewProps {
  name: string
  siteLabel: string | null
  type: Pick<DeviceType, 'manufacturer_name' | 'model' | 'category' | 'height_u' | 'depth'> | null
  typeState: 'ready' | 'loading' | 'error' | 'none'
  /** Read-only: a new device is planned; status follows installation and hostname (ADR-0017). */
  lifecycle: string
  hostname: string | null
  assetTag: string
  serial: string
  serialVerified: boolean
  owner: string
  placement: string
  /** Chosen BMC credential; omitted where the choice is not offered. */
  bmc?: string
}

export function DevicePreview(p: DevicePreviewProps) {
  const t = p.type
  return <EditorPreview>
    <PreviewCard
      visual={t ? <HardwareSchematic heightU={t.height_u} category={t.category} />
        : <p className="hw-caption">{p.typeState === 'loading' ? 'Loading device type…' : p.typeState === 'error' ? 'Device type could not be loaded.' : 'Select a device type to see its size.'}</p>}
      title={p.name.trim() || <span className="preview-empty">Unnamed device</span>}
      subtitle={t ? `${t.manufacturer_name} ${t.model}` : 'No device type selected'}
      status={<LifecycleStatus value={p.lifecycle} />}>
      <Facts label="Device preview">
        <Fact label="Site">{p.siteLabel ?? NONE}</Fact>
        <Fact label="Category">{t ? categoryLabel[t.category] ?? t.category : NONE}</Fact>
        <Fact label="Height">{t ? (t.height_u === 0 ? '0U (non-rack)' : `${t.height_u} U`) : NONE}</Fact>
        <Fact label="Depth">{t ? (t.depth === 'full' ? 'Full depth' : 'Half depth') : NONE}</Fact>
        <Fact label="Hostname">{p.hostname ? <span className="mono">{p.hostname}</span> : NONE}</Fact>
        <Fact label="Asset tag">{p.assetTag.trim() || NONE}</Fact>
        <Fact label="Serial number">{p.serial.trim() ? <>{p.serial.trim()}<small className="block muted">{p.serialVerified ? 'Verified' : 'Not verified'}</small></> : NONE}</Fact>
        <Fact label="Owner">{p.owner.trim() || NONE}</Fact>
        <Fact label="Placement">{p.placement}</Fact>
        {p.bmc !== undefined && <Fact label="BMC credential">{p.bmc}</Fact>}
      </Facts>
    </PreviewCard>
  </EditorPreview>
}

/** Parsed draft values for the rack preview; null where the field is empty or not valid yet. */
export function rackDraft(v: { height_u: string; rated_current_a: string; width_mm: string; depth_mm: string }) {
  const h = wholeNumber(v.height_u)
  return {
    height: h !== null && h >= 1 && h <= 100 ? h : null,
    current: v.rated_current_a.trim() ? decimalNumber(v.rated_current_a) : null,
    width: wholeNumber(v.width_mm),
    depth: wholeNumber(v.depth_mm)
  }
}

interface Proposal { startU: number; heightU: number; face: 'front' | 'rear' | 'full'; state: 'checking' | 'ok' | 'conflict'; label: string }

/**
 * Read-only rack face from the same layout helpers as the rack page.
 * `proposal` draws an outlined block where a placement or reservation would go;
 * it is a drawing of the request, not a check (the server decides).
 */
export function RackFace({ rack, placements, reservations, lane, proposal, label }: {
  rack: { height_u: number; numbering: Numbering; code: string }
  placements: ElevationPlacement[]
  reservations: Reservation[]
  lane: Lane
  proposal?: Proposal | null
  label: string
}) {
  const rowHeight = rack.height_u > 48 ? 9 : rack.height_u > 24 ? 12 : 16
  const width = 240
  const bodyX = 30
  const bodyW = width - bodyX - 2
  const layout = layoutLane({ height_u: rack.height_u, numbering: rack.numbering }, placements, reservations, lane, rowHeight)
  const every = rack.height_u > 24 ? 5 : 1
  const showProposal = proposal && proposal.startU >= 1 && proposal.startU + proposal.heightU - 1 <= rack.height_u && (proposal.face === 'full' || proposal.face === lane)
  const span = showProposal ? spanRows(proposal.startU, proposal.heightU, rack.height_u, rack.numbering) : null
  return <svg className="elev preview-rack" viewBox={`0 0 ${width} ${drawingHeight(rack.height_u, rowHeight)}`} role="img" aria-label={label}>
    <rect className="elev-frame" x={bodyX - 1} y={GEOMETRY.padding - 1} width={bodyW + 2} height={rack.height_u * rowHeight + 2} rx={3} />
    {layout.rows.map(r => <g key={r.u}>
      {(r.u === 1 || r.u % every === 0 || (r.u === rack.height_u && r.u % every > 2)) && <text className="elev-u" x={bodyX - 6} y={r.y + rowHeight / 2} textAnchor="end" dominantBaseline="central" style={{ fontSize: Math.min(11, rowHeight) }}>{r.u}</text>}
      <rect className={`elev-slot elev-slot-${r.state}`} x={bodyX} y={r.y} width={bodyW} height={rowHeight} />
    </g>)}
    {layout.reservations.map(r => <rect key={r.item.id} className="elev-reserved" x={bodyX + 1} y={r.y + 1} width={bodyW - 2} height={r.height - 2} rx={2} />)}
    {layout.ghosts.map(g => <rect key={g.item.placement_id} className="elev-ghost" x={bodyX + 2} y={g.y + 1} width={bodyW - 4} height={g.height - 2} rx={2} />)}
    {layout.devices.map(d => <rect key={d.item.placement_id} className="elev-device" x={bodyX + 1} y={d.y + 1} width={bodyW - 2} height={d.height - 2} rx={2} />)}
    {span && proposal && <g>
      <rect className={proposal.state === 'conflict' ? 'elev-proposed elev-proposed-bad' : 'elev-proposed'} x={bodyX + 1} y={rowY(span.row, rowHeight) + 1} width={bodyW - 2} height={span.rows * rowHeight - 2} rx={2} />
      {span.rows * rowHeight >= 12 && <text className="elev-proposed-text" x={bodyX + 8} y={rowY(span.row, rowHeight) + (span.rows * rowHeight) / 2} dominantBaseline="central">{proposal.label}</text>}
    </g>}
  </svg>
}

export function RackPreview({ code, name, roomLabel, heightU, numbering, current, width, depth, elevation, proposedHeight, currentHeight }: {
  code: string
  name: string
  roomLabel: string | null
  heightU: number | null
  numbering: Numbering
  current: number | null
  width: number | null
  depth: number | null
  /** Edit only: the rack's real contents, or its loading/error state. */
  elevation?: { state: 'loading' | 'error' } | { state: 'ready'; placements: ElevationPlacement[]; reservations: Reservation[] }
  proposedHeight?: boolean
  /** Edit only: the saved height, drawn instead when the draft height would cut off units in use. */
  currentHeight?: number
}) {
  const ready = elevation?.state === 'ready' ? elevation : null
  const used = ready ? [...ready.placements.map(p => p.start_u + p.height_u - 1), ...ready.reservations.filter(r => r.status === 'active').map(r => r.start_u + r.height_u - 1)] : []
  const highest = used.length ? Math.max(...used) : 0
  const cut = heightU !== null && highest > heightU
  const fmtA = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })
  let visual
  if (heightU === null) visual = <p className="hw-caption">Enter a height from 1 to 100 U to draw the rack.</p>
  else if (elevation?.state === 'loading') visual = <p className="hw-caption">Loading the rack's current contents…</p>
  else if (elevation?.state === 'error') visual = <p className="hw-caption">The rack's current contents could not be loaded. The drawing is not shown, so it cannot suggest the rack is empty.</p>
  else {
    const drawnHeight = cut && currentHeight ? currentHeight : heightU
    const where = numbering === 'bottom_up' ? 'U1 at the bottom' : 'U1 at the top'
    visual = <>
      <RackFace rack={{ height_u: drawnHeight, numbering, code: code || 'new' }} placements={ready ? ready.placements : []} reservations={ready ? ready.reservations : []} lane="front"
        label={`Rack ${code || 'draft'}, ${drawnHeight} U, ${where}`} />
      <p className="hw-caption">{where}{!ready ? ', empty new rack' : cut ? `, saved height ${drawnHeight} U with its current contents` : proposedHeight ? ', current contents at the new height' : ', current contents'}</p>
    </>
  }
  return <EditorPreview state={elevation ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard visual={visual}
      title={code.trim() ? `${code.trim().toUpperCase()}${name.trim() ? ` · ${name.trim()}` : ''}` : <span className="preview-empty">New rack</span>}
      subtitle={roomLabel ?? 'No room selected'}>
      <Facts label="Rack preview">
        <Fact label="Height">{heightU !== null ? `${heightU} U` : NONE}</Fact>
        <Fact label="Current limit">{current !== null ? `${fmtA.format(current)} A` : 'No limit set'}</Fact>
        <Fact label="Width">{width !== null ? `${width} mm` : NONE}</Fact>
        <Fact label="Depth">{depth !== null ? `${depth} mm` : NONE}</Fact>
      </Facts>
      {cut && <p className="editor-notice editor-notice-error" role="alert">Units up to U{highest} are in use. A height of {heightU} U would cut them off; the server will refuse it.</p>}
    </PreviewCard>
  </EditorPreview>
}

export const placementSummary = (p: { rack_code: string; room_code: string; start_u: number; height_u: number; face: string }) =>
  `${p.room_code} · ${p.rack_code}, ${unitRange(p.start_u, p.height_u)}, ${faceWords(p.face)}`

