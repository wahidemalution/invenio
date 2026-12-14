import type { Freshness, HardwareComponent, Health, PowerState } from '@/api/client'
import type { Tone } from '@/components/status/Status'

export const NONE = '—'
type View = { tone: Tone; label: string }

const health: Record<Health, View> = {
  ok: { tone: 'healthy', label: 'Sehat' },
  warning: { tone: 'warning', label: 'Peringatan' },
  critical: { tone: 'critical', label: 'Kritis' },
  unknown: { tone: 'unknown', label: 'Tidak diketahui' }
}
export const healthView = (h: Health | null | undefined): View => h ? health[h] : { tone: 'unknown', label: NONE }

const power: Record<PowerState, View> = {
  on: { tone: 'healthy', label: 'Menyala' },
  off: { tone: 'unknown', label: 'Mati' },
  powering_on: { tone: 'warning', label: 'Sedang menyala' },
  powering_off: { tone: 'warning', label: 'Sedang mati' },
  unknown: { tone: 'unknown', label: 'Tidak diketahui' }
}
/** Host power is its own axis: "Mati" is not a fault, so it is neutral. */
export const powerView = (p: PowerState | null | undefined): View => p ? power[p] : { tone: 'unknown', label: NONE }

const freshness: Record<Freshness, View> = {
  fresh: { tone: 'healthy', label: 'Terbaru' },
  stale: { tone: 'warning', label: 'Basi' },
  never_observed: { tone: 'unknown', label: 'Belum pernah terbaca' }
}
export const freshnessView = (f: Freshness): View => freshness[f]

/** A part the BMC reports as faulty, or that stopped appearing. */
export const needsAttention = (c: HardwareComponent) => c.health === 'critical' || c.health === 'warning' || c.suspected_missing

export const presenceLabel: Record<string, string> = { present: 'Terpasang', absent: 'Tidak ada', not_observed: 'Tidak teramati' }

export const categoryLabel: Record<string, string> = {
  memory: 'RAM', processor: 'Prosesor', psu: 'Power Supply (PSU)', fan: 'Kipas', drive: 'Disk', volume: 'Volume RAID'
}

export const groupLabel: Record<string, string> = { state: 'Status host', telemetry: 'Telemetri', components: 'Komponen', events: 'Log event' }

export const completenessLabel: Record<string, string> = { complete: 'Lengkap', partial: 'Sebagian', failed: 'Gagal', unsupported: 'Tidak didukung' }

export const readingLabel: Record<string, string> = {
  power_consumed_w: 'Konsumsi daya', current_a: 'Arus input', temperature_c: 'Suhu', fan_rpm: 'Putaran kipas', fan_percent: 'Kecepatan kipas'
}

export const roleLabel: Record<string, string> = { inlet: 'Inlet', exhaust: 'Exhaust', cpu: 'CPU', other: 'Lainnya' }

export const changeLabel: Record<string, string> = {
  appeared: 'Terdeteksi', health_changed: 'Kesehatan berubah', replaced: 'Diganti', suspected_missing: 'Diduga hilang', returned: 'Kembali terbaca', retired: 'Dilepas'
}

export const pollErrorText: Record<string, string> = {
  unreachable: 'BMC tidak menjawab.',
  auth_failed: 'Kredensial ditolak; pemantauan dijeda 15 menit.',
  tls_failed: 'Sertifikat BMC tidak cocok dengan pengaturan TLS.',
  out_of_scope: 'Alamat di luar jaringan manajemen yang disetujui.',
  forbidden_address: 'Kelas alamat tidak diizinkan.',
  credential_unreadable: 'Kredensial tersimpan tidak dapat dibuka.',
  protocol_error: 'Jawaban BMC tidak terbaca.',
  no_system: 'Sistem Redfish belum dipilih.'
}

const unitSuffix: Record<string, string> = { W: ' W', A: ' A', Cel: ' °C', RPM: ' RPM', '%': ' %' }
const num = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })

/** A reading with its unit. A missing or invalid value is "—", never 0. */
export function formatReading(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NONE
  return num.format(value) + (unitSuffix[unit] ?? ' ' + unit)
}

export function formatCapacity(mib: number | null | undefined): string {
  if (mib === null || mib === undefined) return NONE
  return mib >= 1024 * 1024 ? num.format(mib / 1024 / 1024) + ' TiB' : num.format(mib / 1024) + ' GiB'
}

/** Refresh while the page is visible; the collector polls state every 30 s. */
export const MONITOR_REFRESH_MS = 15_000
