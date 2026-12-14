import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type SystemStatus, type TestNotification } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { NONE, orNone, QueryState, usePermission } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { ageText, backupView, channelLabel, channelView, dayText, errorCodeText, formatBytes, roleLabel, storageView, volumeLabel } from './system'

const REFRESH_MS = 15_000

function Summary({ s, now }: { s: SystemStatus; now: number }) {
  const b = backupView(s, now)
  const db = s.storage.find(v => v.volume === 'database')
  const dv = db && storageView(db, now)
  const alive = s.processes.filter(p => p.alive)
  const missing = (['collector', 'worker'] as const).filter(r => !alive.some(p => p.role === r))
  const on = s.channels.filter(c => c.enabled)
  return <Card className="stats" role="group" aria-label="Ringkasan sistem">
    <div className="stat"><span className="stat-label">Backup terakhir</span><strong className="stat-text">{b.age}</strong><Status tone={b.tone}>{b.label}</Status></div>
    <div className="stat"><span className="stat-label">Sisa disk database</span><strong>{dv ? `${dv.freePct}%` : NONE}</strong>
      {db && dv ? <><Status tone={dv.tone}>{dv.label}</Status><span className="stat-foot">{formatBytes(db.free_bytes)} dari {formatBytes(db.total_bytes)}</span></> : <span className="stat-foot">Belum diukur</span>}</div>
    <div className="stat"><span className="stat-label">Proses berjalan</span><strong>{alive.length}</strong>
      {missing.length === 0 ? <Status tone="healthy">Collector dan worker aktif</Status> : <Status tone="critical">{missing.map(r => roleLabel[r]).join(' dan ')} tidak aktif</Status>}</div>
    <div className="stat"><span className="stat-label">Notifikasi keluar</span><strong className="stat-text">{on.length ? on.map(c => channelLabel[c.channel]).join(', ') : 'Mati'}</strong>
      <span className="stat-foot">{on.length ? 'Alert dikirim ke luar aplikasi' : 'Alert hanya terlihat di aplikasi ini'}</span></div>
  </Card>
}

function Backups({ s, tz }: { s: SystemStatus; tz: string }) {
  if (!s.backups.length) return <p className="empty">Belum ada backup. Container backup membuat yang pertama beberapa menit setelah dijalankan.</p>
  return <div className="table-scroll"><Table aria-label="Riwayat backup">
    <TableHeader><TableRow><TableHead>Mulai</TableHead><TableHead>Hasil</TableHead><TableHead>Ukuran</TableHead><TableHead>Berkas</TableHead></TableRow></TableHeader>
    <TableBody>{s.backups.map(b => <TableRow key={b.started_at}>
      <TableCell>{formatTime(b.started_at, tz)}</TableCell>
      <TableCell>{b.status === 'ok' ? <Status tone="healthy">Berhasil</Status> : b.status === 'running' ? <Status>Berjalan</Status>
        : <><Status tone="critical">Gagal</Status>{b.error_code && <p className="field-hint">{errorCodeText(b.error_code)}</p>}</>}</TableCell>
      <TableCell>{b.size_bytes === null ? NONE : formatBytes(b.size_bytes)}</TableCell>
      <TableCell>{b.file_name ? <code>{b.file_name}</code> : NONE}{b.removed && <p className="field-hint">Sudah dihapus karena melewati masa simpan</p>}</TableCell>
    </TableRow>)}</TableBody>
  </Table></div>
}

const POLL_MS = 1000
const POLL_TRIES = 40

/** Queues a test and waits for the worker's answer. */
async function sendTest(channel: TestNotification['channel']): Promise<TestNotification> {
  let t = await api.testNotification(channel)
  for (let i = 0; t.status === 'pending' && i < POLL_TRIES; i++) {
    await new Promise(r => setTimeout(r, POLL_MS))
    t = await api.getTestNotification(t.id)
  }
  return t
}

function ChannelRow({ c, tz, canTest }: { c: SystemStatus['channels'][number]; tz: string; canTest: boolean }) {
  const client = useQueryClient()
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const test = useMutation({
    mutationFn: () => sendTest(c.channel),
    onMutate: () => setResult(null),
    onSuccess: t => setResult(t.status === 'sent' ? { ok: true, text: 'Pesan uji terkirim.' }
      : t.status === 'pending' ? { ok: false, text: 'Belum terkirim. Periksa apakah worker aktif.' }
        : { ok: false, text: `Gagal: ${t.last_error ? errorCodeText(t.last_error) : 'kanal dimatikan'}.` }),
    onError: e => setResult({ ok: false, text: e instanceof ApiError ? errorText(e) : 'Pesan uji gagal dikirim.' }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['system-status'] })
  })
  const v = channelView(c)
  return <TableRow>
    <TableCell>{channelLabel[c.channel]}</TableCell>
    <TableCell><Status tone={v.tone}>{v.label}</Status>{v.tone === 'critical' && c.last_error && <p className="field-hint">{errorCodeText(c.last_error)}</p>}</TableCell>
    <TableCell className="wrap">{orNone(c.target)}</TableCell>
    <TableCell>{c.enabled ? c.min_severity === 'critical' ? 'Hanya kritis' : 'Peringatan dan kritis' : NONE}</TableCell>
    <TableCell>{formatTime(c.last_success_at, tz)}{c.pending > 0 && <p className="field-hint">{c.pending} menunggu dikirim</p>}</TableCell>
    <TableCell>{canTest && c.enabled && <Button variant="outline" size="sm" disabled={test.isPending} onClick={() => test.mutate()} aria-label={`Kirim pesan uji lewat ${channelLabel[c.channel]}`}>{test.isPending ? 'Mengirim…' : 'Kirim pesan uji'}</Button>}
      {result && <p className={result.ok ? 'field-hint' : 'form-error'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}</TableCell>
  </TableRow>
}

/** Settings → Sistem: the platform's own health (ADR-0013). */
export function SystemPage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const status = useQuery({ queryKey: ['system-status'], queryFn: () => api.systemStatus(), refetchInterval: REFRESH_MS })
  const s = status.data
  const now = status.dataUpdatedAt
  return <>
    <div className="page-header"><div><h1>Sistem</h1><p><span>Backup, ruang disk, proses, dan notifikasi aplikasi ini sendiri.</span></p></div></div>
    <QueryState query={status} what="status sistem" isEmpty={false} emptyText="">
      {s && <>
        <Summary s={s} now={now} />
        <div className="stack">
          <Section title="Backup" detail="Dibuat otomatis dan dienkripsi. Simpan kunci pembuka dan salinan berkasnya di luar server ini."><Backups s={s} tz={tz} /></Section>
          <Section title="Notifikasi" detail="Alamat tujuan diatur lewat berkas konfigurasi server, bukan dari halaman ini.">
            {s.channels.length === 0 ? <p className="empty">Worker belum melaporkan kanal notifikasi.</p> : <div className="table-scroll"><Table aria-label="Kanal notifikasi">
              <TableHeader><TableRow><TableHead>Kanal</TableHead><TableHead>Status</TableHead><TableHead>Tujuan</TableHead><TableHead>Tingkat alert</TableHead><TableHead>Terakhir terkirim</TableHead><TableHead><span className="sr-only">Aksi</span></TableHead></TableRow></TableHeader>
              <TableBody>{s.channels.map(c => <ChannelRow key={c.channel} c={c} tz={tz} canTest={perm.global('system.manage')} />)}</TableBody>
            </Table></div>}
          </Section>
          <Section title="Proses" detail={s.polls_overdue === 0 ? 'Tidak ada polling yang terlambat.' : `${s.polls_overdue} polling terlambat, paling lama ${Math.round(s.poll_lag_seconds)} detik.`}>
            {s.processes.length === 0 ? <p className="empty">Belum ada proses yang melapor dalam 24 jam terakhir.</p> : <div className="table-scroll"><Table aria-label="Proses">
              <TableHeader><TableRow><TableHead>Proses</TableHead><TableHead>Status</TableHead><TableHead>Berjalan sejak</TableHead><TableHead>Terakhir melapor</TableHead><TableHead>Nama</TableHead></TableRow></TableHeader>
              <TableBody>{s.processes.map(p => <TableRow key={p.owner}>
                <TableCell>{roleLabel[p.role]}</TableCell>
                <TableCell>{p.alive ? <Status tone="healthy">Aktif</Status> : <Status tone="unknown">Berhenti</Status>}</TableCell>
                <TableCell>{formatTime(p.started_at, tz)}</TableCell>
                <TableCell>{ageText(now - Date.parse(p.last_seen_at))}</TableCell>
                <TableCell><code>{p.owner}</code></TableCell>
              </TableRow>)}</TableBody>
            </Table></div>}
          </Section>
          <Section title="Penyimpanan data">
            <div className="section-body"><dl className="facts system-facts">
              <div><dt>Ukuran database</dt><dd>{formatBytes(s.database_bytes)}</dd></div>
              {s.storage.map(v => { const x = storageView(v, now); return <div key={v.volume}><dt>{volumeLabel[v.volume]}</dt><dd>{formatBytes(v.free_bytes)} tersisa dari {formatBytes(v.total_bytes)} <Status tone={x.tone}>{x.label}</Status></dd></div> })}
              <div><dt>Tempat data hari ini dan besok</dt><dd>{s.samples.today_ready && s.samples.tomorrow_ready ? <Status tone="healthy">Siap</Status> : <Status tone="critical">Belum siap</Status>}</dd></div>
              <div><dt>Data mentah tertua</dt><dd>{s.samples.oldest_day ? dayText(s.samples.oldest_day) : NONE}</dd></div>
              <div><dt>Alert terakhir dievaluasi</dt><dd>{s.alerts_checked_at ? ageText(now - Date.parse(s.alerts_checked_at)) : NONE}</dd></div>
              <div><dt>Versi skema database</dt><dd>{s.schema_version}</dd></div>
            </dl></div>
          </Section>
        </div>
      </>}
    </QueryState>
  </>
}
