import type { Alert, AlertDetail, Health } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { categoryLabel, formatReading, healthView, NONE, presenceLabel } from '@/features/monitoring/monitoring'
import { channelLabel, errorCodeText, formatBytes, volumeLabel } from '@/features/system/system'
import { formatTime } from '@/lib/time'

export const severityView: Record<Alert['severity'], { tone: Tone; label: string }> = {
  critical: { tone: 'critical', label: 'Kritis' }, warning: { tone: 'warning', label: 'Peringatan' }
}
export const statusLabel: Record<Alert['status'], string> = { open: 'Terbuka', acknowledged: 'Diakui', resolved: 'Selesai' }

export const ruleLabel: Record<Alert['rule'], string> = {
  bmc_unreachable: 'BMC tidak terjangkau', bmc_auth_failed: 'Kredensial BMC ditolak', bmc_tls_failed: 'Sertifikat BMC tidak cocok', data_stale: 'Data basi',
  component_critical: 'Komponen kritis', component_warning: 'Komponen bermasalah', component_missing: 'Komponen diduga hilang',
  inlet_temperature: 'Suhu inlet tinggi', collector_offline: 'Collector tidak aktif', poll_lag: 'Polling tertunda',
  backup_overdue: 'Backup bermasalah', partition_missing: 'Partisi data belum siap', retention_stalled: 'Pembersihan data tertunda', storage_low: 'Ruang disk menipis', notify_failed: 'Notifikasi gagal dikirim'
}

export const historyLabel: Record<AlertDetail['history'][number]['kind'], string> = {
  opened: 'Dibuka', acknowledged: 'Diakui', resolved: 'Diselesaikan', suppressed: 'Ditekan pemeliharaan', unsuppressed: 'Tidak lagi ditekan', severity_changed: 'Tingkat berubah'
}

const evidenceLabel: Record<string, string> = {
  // Display order: what it is, its state, then where and when it was read.
  category: 'Kategori', slot: 'Slot', serial: 'Nomor seri', health: 'Kesehatan', presence: 'Keberadaan', state_raw: 'Status dari BMC', uri: 'Sumber Redfish', source: 'Sumber Redfish',
  sensor: 'Sensor', values_c: 'Pembacaan terakhir', warn_c: 'Ambang peringatan', crit_c: 'Ambang kritis', observed_at: 'Diamati', last_success_at: 'Terakhir berhasil dibaca',
  last_seen_at: 'Terakhir terlihat', consecutive_failures: 'Gagal berturut-turut', monitored_endpoints: 'BMC yang dipantau', lag_seconds: 'Keterlambatan',
  last_backup_at: 'Backup berhasil terakhir', error_code: 'Penyebab', oldest_day: 'Data mentah tertua', volume: 'Disk', free_bytes: 'Sisa ruang', total_bytes: 'Ukuran disk', channel: 'Kanal'
}

const order = Object.keys(evidenceLabel)
const rank = (key: string) => order.includes(key) ? order.indexOf(key) : order.length

/** Evidence as label/value rows. Unknown keys stay visible under their raw name;
 * the device has its own linked row. */
export function evidenceRows(e: Record<string, unknown>, tz: string): { key: string; label: string; value: string }[] {
  return Object.entries(e).filter(([key]) => key !== 'device').toSorted(([a], [b]) => rank(a) - rank(b)).map(([key, v]) => ({ key, label: evidenceLabel[key] ?? key, value: evidenceValue(key, v, tz) }))
}

function evidenceValue(key: string, v: unknown, tz: string): string {
  if (v === null || v === undefined || v === '') return NONE
  if (key.endsWith('_at') && typeof v === 'string') return formatTime(v, tz)
  if (key.endsWith('_c')) return (Array.isArray(v) ? v : [v]).map(n => formatReading(Number(n), 'Cel')).join(', ')
  if (key.endsWith('_bytes')) return formatBytes(Number(v))
  if (key === 'error_code') return errorCodeText(String(v))
  if (key === 'volume') return volumeLabel[String(v)] ?? String(v)
  if (key === 'channel') return channelLabel[String(v)] ?? String(v)
  if (key === 'lag_seconds') return `${String(v)} detik`
  if (key === 'health') return healthView(v as Health)?.label ?? String(v)
  if (key === 'presence') return presenceLabel[String(v)] ?? String(v)
  if (key === 'category') return categoryLabel[String(v)] ?? String(v)
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}
