import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { pageList } from './pages'

/** "21 to 40 of 45" and numbered pages under a table. One page shows the count only.
 *  With a noun it reads "Showing 16–25 of 25 endpoints" and the arrows get their words. */
export function Pager({ label, noun, page, size, total, onPage, tools }: { label: string; noun?: [one: string, many: string]; page: number; size: number; total: number; onPage: (page: number) => void; tools?: ReactNode }) {
  const pages = Math.max(1, Math.ceil(total / size))
  if (total === 0) return null
  const from = (page - 1) * size + 1, to = Math.min(page * size, total)
  const step = noun ? 'sm' : 'icon-sm'
  return <nav className="pager" aria-label={label}>
    <p role="status">{noun ? `Showing ${from}–${to} of ${total} ${total === 1 ? noun[0] : noun[1]}` : `${from} to ${to} of ${total}`}</p>
    {tools}
    {pages > 1 && <div className="pager-pages">
      <Button variant="ghost" size={step} aria-label="Previous page" title="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft />{noun && <span>Previous</span>}</Button>
      {pageList(page, pages).map((n, i) => n === null
        ? <span key={`gap-${i}`} className="pager-gap" aria-hidden="true">…</span>
        : <Button key={n} variant={n === page ? 'default' : 'ghost'} size="icon-sm" aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} onClick={() => { if (n !== page) onPage(n) }}>{n}</Button>)}
      <Button variant="ghost" size={step} aria-label="Next page" title="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)}>{noun && <span>Next</span>}<ChevronRight /></Button>
    </div>}
  </nav>
}
