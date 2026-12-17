import { Status } from '@/components/status/Status'
import { limitText, limitTone } from './power'

/** Drawn share of a rack's ampere limit: a status badge from 80%, plain text below it. */
export function LimitNote({ amps, limit }: { amps: number | null | undefined; limit: number | null | undefined }) {
  const tone = limitTone(amps, limit)
  const text = limitText(amps, limit)
  return tone ? <span className="block"><Status tone={tone}>{text}</Status></span> : <small className="block muted">{text}</small>
}
