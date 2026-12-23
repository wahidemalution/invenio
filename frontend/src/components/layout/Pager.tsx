import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { pageList } from './pages'

/** "21 to 40 of 45" and numbered pages under a table. One page shows the count only. */
export function Pager({ label, page, size, total, onPage }: { label: string; page: number; size: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size))
  if (total === 0) return null
  return <nav className="pager" aria-label={label}>
    <p role="status">{(page - 1) * size + 1} to {Math.min(page * size, total)} of {total}</p>
    {pages > 1 && <div className="pager-pages">
      <Button variant="ghost" size="icon-sm" aria-label="Previous page" title="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft /></Button>
      {pageList(page, pages).map((n, i) => n === null
        ? <span key={`gap-${i}`} className="pager-gap" aria-hidden="true">…</span>
        : <Button key={n} variant={n === page ? 'default' : 'ghost'} size="icon-sm" aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} onClick={() => { if (n !== page) onPage(n) }}>{n}</Button>)}
      <Button variant="ghost" size="icon-sm" aria-label="Next page" title="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)}><ChevronRight /></Button>
    </div>}
  </nav>
}
