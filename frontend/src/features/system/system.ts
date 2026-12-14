import type { SystemStatus } from '@/api/client'
import type { Tone } from '@/components/status/Status'

export const volumeLabel: Record<string, string> = { database: 'Disk database', backup: 'Disk backup' }
export const channelLabel: Record<string, string> = { webhook: 'Webhook', email: 'Email' }
export const roleLabel: Record<string, string> = { collector: 'Collector', worker: 'Worker' }

const units = ['B', 'KB', 'MB', 'GB', 'TB']
const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })
/** Binary sizes with the unit names people know. */
export function formatBytes(n: number): string {
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${number.format(n)} ${units[i]}`
}

const codes: Record<string, string> = {
  dump_failed: 'Database tidak selesai dibaca', verify_failed: 'Isi backup tidak lolos pemeriksaan', write_failed: 'Berkas tidak bisa ditulis, periksa ruang disk',
  empty_file: 'Berkas backup kosong', recipient_missing: 'Kunci enkripsi backup belum ada', interrupted: 'Terhenti sebelum selesai', restored_from_backup: 'Terhenti karena database dipulihkan',
  timeout: 'Tidak ada jawaban', unreachable: 'Server tujuan tidak bisa dihubungi', tls_failed: 'Sertifikat tujuan tidak dipercaya',
  starttls_missing: 'Server email tidak mendukung enkripsi', smtp_auth_failed: 'Login ke server email ditolak'
}
/** Indonesian text for a stable error code; an unknown code stays visible. */
export function errorCodeText(code: string): string {
  const http = /^(http|smtp)_(\d{3})$/.exec(code)
  if (http) return `Ditolak tujuan (kode ${http[2]})`
  return codes[code] ?? code
}

const HOUR = 3600_000
const MAX_AGE_H = 26

/** Same limits as the backup_overdue alert rule. */
export function backupView(s: Pick<SystemStatus, 'last_good_backup_at' | 'backups'>, now: number): { tone: Tone; label: string; age: string } {
  const last = s.last_good_backup_at ? Date.parse(s.last_good_backup_at) : null
  const age = last === null ? 'Belum pernah' : ageText(now - last)
  if (last !== null && now - last > MAX_AGE_H * HOUR) return { tone: 'critical', label: 'Terlambat', age }
  const newest = s.backups.find(b => b.status !== 'running')
  if (newest?.status === 'failed') return { tone: last === null ? 'critical' : 'warning', label: 'Percobaan terakhir gagal', age }
  if (last === null) return { tone: 'unknown', label: 'Belum ada backup', age }
  return { tone: 'healthy', label: 'Aman', age }
}

export function ageText(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  if (min < 1) return 'Baru saja'
  if (min < 60) return `${min} menit lalu`
  if (min < 48 * 60) return `${Math.floor(min / 60)} jam lalu`
  return `${Math.floor(min / 1440)} hari lalu`
}

const STALE_MS = 10 * 60_000
/** Same limits as the storage_low alert rule. An old measurement proves nothing. */
export function storageView(v: SystemStatus['storage'][number], now: number): { tone: Tone; label: string; freePct: number } {
  const free = v.free_bytes / v.total_bytes
  const freePct = Math.floor(free * 100)
  if (now - Date.parse(v.checked_at) > STALE_MS) return { tone: 'unknown', label: 'Data basi', freePct }
  if (free < .07) return { tone: 'critical', label: 'Hampir habis', freePct }
  if (free < .15) return { tone: 'warning', label: 'Menipis', freePct }
  return { tone: 'healthy', label: 'Cukup', freePct }
}

export function channelView(c: SystemStatus['channels'][number]): { tone: Tone; label: string } {
  if (!c.enabled) return { tone: 'unknown', label: 'Mati' }
  if (c.last_failure_at && (!c.last_success_at || c.last_failure_at > c.last_success_at)) return { tone: 'critical', label: 'Gagal mengirim' }
  return c.last_success_at ? { tone: 'healthy', label: 'Aktif' } : { tone: 'unknown', label: 'Aktif, belum pernah mengirim' }
}

const day = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
/** A calendar day such as 2026-12-01, without a time. */
export function dayText(d: string): string { return day.format(new Date(d + 'T00:00:00Z')) }
