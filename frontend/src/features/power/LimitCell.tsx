import { Status } from '@/components/status/Status'
import { limitPercent, ampsText, loadStatus } from './power'

/** Share of the limit as text and a bar with a mark at 80%. The bar stops at 100%; the text does not. */
export function LimitCell({ amps, limit }: { amps: number | null; limit: number | null }) {
  const status = loadStatus(amps, limit)
  if (status === 'no-reading') return <span className="muted">No reading</span>
  if (status === 'no-limit' || amps === null || limit === null) return <span className="muted">No limit set</span>
  return <div className={`limit-cell limit-${status}`}>
    <div className="limit-text"><span>{limitPercent(amps, limit)} of {ampsText(limit)}</span>
      {status !== 'normal' && <Status tone={status === 'over' ? 'critical' : 'warning'}>{status === 'over' ? 'At or over limit' : 'Near limit'}</Status>}</div>
    <span className="limit-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, amps / limit * 100)}%` }} /></span>
  </div>
}
