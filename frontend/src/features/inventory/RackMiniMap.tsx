import { useQuery } from '@tanstack/react-query'
import { api, type Device } from '@/api/client'
import { spanRows, uLabels, unitRange } from './elevation'

const WIDTH = 92
const HEIGHT = 132
const BODY = { x: 24, width: 64, top: 2 }

/** Where the device sits in its rack. Other units are left blank: this drawing says nothing about them. */
export function RackMiniMap({ placement }: { placement: NonNullable<Device['placement']> }) {
  const { data } = useQuery({ queryKey: ['elevation', placement.rack_id], queryFn: () => api.elevation(placement.rack_id) })
  if (!data) return null
  const { height_u, numbering } = data.rack
  const unit = (HEIGHT - BODY.top * 2) / height_u
  const span = spanRows(placement.start_u, placement.height_u, height_u, numbering)
  const labels = uLabels(height_u, numbering)
  return <figure className="mini-rack">
    <svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`${unitRange(placement.start_u, placement.height_u)} dari ${height_u} U di rack ${placement.rack_code}`}>
      <rect className="elev-frame" x={BODY.x} y={BODY.top} width={BODY.width} height={HEIGHT - BODY.top * 2} rx={2} />
      {Array.from({ length: height_u - 1 }, (_, i) => <line key={i} className="mini-rack-line" x1={BODY.x + 1} x2={BODY.x + BODY.width - 1} y1={BODY.top + (i + 1) * unit} y2={BODY.top + (i + 1) * unit} />)}
      <rect className="mini-rack-device" x={BODY.x} y={BODY.top + span.row * unit} width={BODY.width} height={Math.max(3, span.rows * unit)} />
      <text className="elev-u" x={BODY.x - 6} y={BODY.top + 5} textAnchor="end" dominantBaseline="central">{labels[0]}</text>
      <text className="elev-u" x={BODY.x - 6} y={HEIGHT - BODY.top - 5} textAnchor="end" dominantBaseline="central">{labels.at(-1)}</text>
    </svg>
    <figcaption>Rack {placement.rack_code}</figcaption>
  </figure>
}
