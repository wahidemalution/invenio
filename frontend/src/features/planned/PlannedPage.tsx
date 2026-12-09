import { Link, useLocation } from 'react-router'
import { ArrowRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PendingData, Section } from '@/components/layout/Section'
import { findNavItem } from '@/app/navigation'

/** Honest placeholder for a route whose milestone has not shipped yet. */
export function PlannedPage() {
  const { pathname } = useLocation()
  const item = findNavItem(pathname)
  if (!item) return <NotFoundPage />
  return <>
    <div className="page-header">
      <div>
        <h1>{item.label}</h1>
        <p><Badge variant="secondary">{item.milestone}</Badge><span>{item.summary}</span></p>
      </div>
    </div>
    <Section title="Belum tersedia">
      <PendingData>Layar ini dibangun di milestone {item.milestone}. Belum ada data yang ditampilkan.</PendingData>
    </Section>
  </>
}

export function NotFoundPage() {
  return <>
    <div className="page-header"><div><h1>Halaman tidak tersedia</h1></div></div>
    <Button variant="outline" asChild><Link to="/overview">Buka ikhtisar<ArrowRight /></Link></Button>
  </>
}
