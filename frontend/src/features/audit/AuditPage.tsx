import { useInfiniteQuery } from '@tanstack/react-query'
import { api, type AuditEvent } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'

const actions: Record<string, string> = {
  'auth.login': 'Masuk',
  'auth.logout': 'Keluar',
  'auth.mfa_verify': 'Verifikasi 2 langkah',
  'auth.mfa_setup': 'Mulai pengaturan 2 langkah',
  'auth.mfa_enabled': 'Aktifkan 2 langkah',
  'auth.password_change': 'Ganti password',
  'auth.reauth': 'Konfirmasi ulang identitas',
  'authz.denied': 'Akses ditolak',
  'users.bootstrap_admin': 'Buat administrator pertama',
  'users.create': 'Buat pengguna',
  'users.password_reset': 'Atur password sementara',
  'users.disable': 'Nonaktifkan pengguna',
  'users.enable': 'Aktifkan pengguna',
  'users.grant_role': 'Berikan peran',
  'users.revoke_role': 'Cabut peran',
  'sites.create': 'Buat site'
}

const results: Record<AuditEvent['result'], { tone: Tone; label: string }> = {
  success: { tone: 'healthy', label: 'Berhasil' },
  denied: { tone: 'critical', label: 'Ditolak' },
  failure: { tone: 'warning', label: 'Gagal' }
}

function detailText(e: AuditEvent) {
  const d = e.details as Record<string, unknown>
  const parts: string[] = []
  if (typeof d.reason === 'string') parts.push(`alasan: ${d.reason}`)
  if (typeof d.permission === 'string') parts.push(`izin: ${d.permission}`)
  if (typeof d.role === 'string') parts.push(`peran: ${d.role}`)
  if (typeof d.code === 'string') parts.push(`kode: ${d.code}`)
  if (typeof d.username === 'string') parts.push(`username: ${d.username}`)
  if (typeof d.method === 'string') parts.push(`${d.method} ${String(d.path ?? '')}`)
  return parts.join(' · ') || '—'
}

export function AuditPage() {
  const tz = useDisplayTimezone()
  const audit = useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam }) => api.audit(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = audit.data?.pages.flatMap(p => p.items) ?? []

  let body
  if (audit.isPending) body = <p className="empty" role="status">Memuat jejak audit…</p>
  else if (audit.isError) body = <div className="empty" role="alert">{errorText(audit.error)} <Button variant="link" onClick={() => void audit.refetch()}>Coba lagi</Button></div>
  else if (!rows.length) body = <p className="empty">Belum ada event audit dalam cakupan Anda.</p>
  else body = <>
    <Table aria-label="Jejak audit">
      <TableHeader><TableRow>
        <TableHead>Waktu</TableHead><TableHead>Pelaku</TableHead><TableHead>Aksi</TableHead><TableHead>Hasil</TableHead><TableHead>Detail</TableHead><TableHead>IP</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(e => <TableRow key={e.id}>
        <TableCell className="nowrap">{formatTime(e.occurred_at, tz)}</TableCell>
        <TableCell>{e.actor_username ?? '—'}</TableCell>
        <TableCell title={e.action}>{actions[e.action] ?? e.action}</TableCell>
        <TableCell><Status tone={results[e.result].tone}>{results[e.result].label}</Status></TableCell>
        <TableCell className="audit-detail">{detailText(e)}</TableCell>
        <TableCell className="nowrap">{e.ip ?? '—'}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {audit.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>
      {audit.isFetchingNextPage ? 'Memuat…' : 'Muat event lebih lama'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Audit</h1><p><span>Login, perubahan akun, dan akses yang ditolak. Catatan tidak dapat diubah atau dihapus oleh aplikasi.</span></p></div>
      <Button variant="outline" onClick={() => void audit.refetch()} disabled={audit.isFetching}>Muat ulang</Button>
    </div>
    <Section title="Event terbaru">{body}</Section>
  </>
}
