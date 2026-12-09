import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Bell, PanelsTopLeft, RefreshCw, Server, Zap, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { PendingData, Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { api, ApiError, type ReadyResponse } from '@/api/client'

interface Stat {
  label: string
  icon: LucideIcon
  to: string
  milestone: string
}

// Values stay empty until the milestone that produces real data ships.
// Missing data is shown as "—", never as 0 (plan ADR-012).
const stats: Stat[] = [
  { label: 'Perangkat', icon: Server, to: '/infrastructure/devices', milestone: 'M2' },
  { label: 'Alert aktif', icon: Bell, to: '/monitoring/alerts', milestone: 'M6' },
  { label: 'Okupansi rack', icon: PanelsTopLeft, to: '/infrastructure/racks', milestone: 'M2' },
  { label: 'Daya terpantau', icon: Zap, to: '/monitoring/power', milestone: 'M6' }
]

const readinessLabel: Record<ReadyResponse['database'], string> = {
  ok: 'Terhubung',
  unavailable: 'Tidak terhubung',
  schema_unknown: 'Skema tidak terbaca',
  schema_outdated: 'Skema perlu migrasi'
}

function formatTime(iso: string, timeZone: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(date)
}

function SystemStatus() {
  const ready = useQuery({ queryKey: ['health', 'ready'], queryFn: ({ signal }) => api.ready(signal), refetchInterval: 30_000 })
  const meta = useQuery({ queryKey: ['meta'], queryFn: ({ signal }) => api.meta(signal) })

  let body
  if (ready.isPending || meta.isPending) {
    body = <div className="empty" role="status">Memeriksa status sistem…</div>
  } else if (ready.isError || meta.isError) {
    const err = (ready.error ?? meta.error) as ApiError | Error
    body = <div className="empty system-error" role="alert">
      <p>Status sistem tidak dapat dimuat. {err.message}</p>
      <Button variant="outline" size="sm" onClick={() => { void ready.refetch(); void meta.refetch() }}><RefreshCw />Coba lagi</Button>
    </div>
  } else {
    const r = ready.data
    const m = meta.data
    body = <Table aria-label="Status sistem">
      <TableBody>
        <TableRow><TableCell>API</TableCell><TableCell><Status tone="healthy">Merespons</Status></TableCell></TableRow>
        <TableRow><TableCell>Database</TableCell><TableCell>
          <Status tone={r.database === 'ok' ? 'healthy' : 'critical'}>{readinessLabel[r.database]}</Status>
        </TableCell></TableRow>
        <TableRow><TableCell>Versi skema</TableCell><TableCell><span className="mono">{r.schema_version} / {r.expected_schema_version}</span></TableCell></TableRow>
        <TableRow><TableCell>Versi aplikasi</TableCell><TableCell><span className="mono">{m.app_version}</span></TableCell></TableRow>
        <TableRow><TableCell>Waktu server</TableCell><TableCell><span className="mono">{formatTime(m.server_time, m.display_timezone)}</span></TableCell></TableRow>
      </TableBody>
    </Table>
  }
  return <Section title="Status sistem" detail="Dibaca langsung dari /health/ready dan /api/v1/meta">{body}</Section>
}

export function OverviewPage() {
  return <>
    <div className="page-header">
      <div>
        <h1>Ikhtisar infrastruktur</h1>
        <p><Badge variant="secondary">M0</Badge><span>Kerangka aplikasi. Data inventaris dan monitoring belum tersedia.</span></p>
      </div>
    </div>
    <Card className="stats" aria-label="Ringkasan metrik">
      {stats.map(({ label, icon: Icon, to, milestone }) => <Link key={label} className="stat" to={to}>
        <span className="stat-label"><Icon />{label}</span>
        <strong aria-label={`${label}: belum ada data`}>—</strong>
        <span className="stat-foot">Tersedia di {milestone}</span>
      </Link>)}
    </Card>
    <div className="dashboard-grid">
      <div className="dashboard-stack">
        <Section title="Alert aktif" detail="Insiden terbuka dan yang sudah diakui" to="/monitoring/alerts" action="Semua alert">
          <PendingData>Belum ada sumber alert. Mesin alert dibangun di M6.</PendingData>
        </Section>
        <Section title="Daya server" detail="Riwayat pembacaan Redfish">
          <PendingData>Belum ada pembacaan daya. Data hanya ditampilkan bila BMC melaporkannya (M5–M6).</PendingData>
        </Section>
      </div>
      <div className="dashboard-stack">
        <SystemStatus />
        <Section title="Kapasitas rack" to="/infrastructure/racks" action="Semua rack">
          <CardContent><PendingData>Belum ada rack. Inventaris rack dibangun di M2.</PendingData></CardContent>
        </Section>
        <Section title="Utilisasi IPAM" detail="Alokasi pada prefix utama" to="/ipam/prefixes" action="Lihat prefix">
          <PendingData>Belum ada prefix. IPAM dibangun di M3.</PendingData>
        </Section>
      </div>
    </div>
  </>
}
