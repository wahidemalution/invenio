import { ApiError, type BmcConnectivity, type BmcEndpoint, type BmcImportRow, type BmcJob, type BmcTestResult } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'

export const NONE = '—'

const statusMap: Record<BmcEndpoint['status'], { tone: Tone; label: string }> = {
  pending: { tone: 'unknown', label: 'Menunggu uji' },
  testing: { tone: 'warning', label: 'Sedang diuji' },
  failed: { tone: 'critical', label: 'Gagal' },
  needs_review: { tone: 'warning', label: 'Perlu tinjauan' },
  ready: { tone: 'healthy', label: 'Siap' }
}

export const isJobActive = (job?: BmcJob | null) => job?.status === 'queued' || job?.status === 'running'

/** Endpoint status as colour plus text. A queued or running job reads as "Sedang diuji". */
export function statusView(e: Pick<BmcEndpoint, 'status' | 'last_job'>): { tone: Tone; label: string } {
  if (isJobActive(e.last_job)) return { tone: 'warning', label: 'Sedang diuji' }
  return statusMap[e.status]
}

const connectivityMap: Record<BmcConnectivity, { tone: Tone; label: string }> = {
  reachable: { tone: 'healthy', label: 'Terjangkau' },
  unreachable: { tone: 'critical', label: 'Tidak terjangkau' },
  auth_failed: { tone: 'critical', label: 'Autentikasi gagal' },
  tls_failed: { tone: 'critical', label: 'TLS gagal' },
  unknown: { tone: 'unknown', label: 'Tidak diketahui' }
}
export function connectivityView(c: BmcConnectivity | null | undefined): { tone: Tone; label: string } {
  return c ? connectivityMap[c] : { tone: 'unknown', label: NONE }
}

/** React Query refetchInterval: every 2 s while a test job is queued or running. */
export const jobPollInterval = (status?: BmcJob['status']): number | false =>
  status === 'queued' || status === 'running' ? 2000 : false

export const jobStatusLabel: Record<BmcJob['status'], string> = {
  queued: 'Dalam antrean', running: 'Berjalan', succeeded: 'Berhasil', failed: 'Gagal', canceled: 'Dibatalkan'
}

const tlsReason: Record<string, string> = {
  pin_mismatch: 'sidik jari sertifikat tidak cocok dengan yang terdaftar',
  unknown_authority: 'sertifikat tidak ditandatangani CA yang terdaftar',
  hostname_mismatch: 'nama di sertifikat tidak cocok',
  expired: 'sertifikat kedaluwarsa atau belum berlaku',
  invalid_certificate: 'sertifikat tidak valid',
  handshake: 'negosiasi TLS gagal'
}

const jobError: Record<string, string> = {
  auth_failed: 'Username atau password BMC ditolak. Ganti kredensial; tidak ada percobaan ulang otomatis.',
  permission_denied: 'Akun BMC tidak punya izin membaca Redfish.',
  unreachable: 'BMC tidak menjawab dalam batas waktu.',
  out_of_scope: 'Alamat di luar jaringan manajemen yang disetujui untuk site ini.',
  forbidden_address: 'Kelas alamat ini tidak pernah diizinkan untuk lalu lintas BMC.',
  credential_unreadable: 'Kredensial tersimpan tidak dapat dibuka. Masukkan ulang kredensial.',
  redirect_refused: 'BMC mengalihkan permintaan; pengalihan ditolak.',
  response_too_large: 'Jawaban BMC melebihi batas ukuran.',
  result_invalid: 'Jawaban BMC berisi nilai yang terlalu panjang atau tidak valid; hasil tidak disimpan.',
  protocol_error: 'Jawaban BMC bukan Redfish yang dikenali.',
  invalid_tls: 'Pengaturan TLS tidak valid.',
  stale: 'Uji ini dilewati karena endpoint diubah setelah uji diantrekan.',
  lease_expired: 'Uji terhenti karena collector tidak menyelesaikannya. Jalankan uji lagi.',
  internal_error: 'Kesalahan di server saat menguji.'
}

/** One-line explanation of a failed or skipped test; null when it succeeded. */
export function jobErrorText(r: BmcTestResult | null | undefined): string | null {
  if (!r?.error_code) return null
  if (r.error_code === 'tls_failed') return `TLS gagal: ${tlsReason[r.tls_reason ?? ''] ?? 'alasan tidak diketahui'}. Periksa sertifikat; koneksi tidak dilanjutkan.`
  return jobError[r.error_code] ?? `Uji gagal (${r.error_code}).`
}

export const matchLabel: Record<string, string> = {
  match: 'Cocok dengan inventaris',
  mismatch: 'Nomor seri berbeda dari inventaris',
  no_inventory_serial: 'Inventaris belum punya nomor seri',
  multiple_systems: 'BMC melaporkan lebih dari satu sistem'
}

export const outcomeView: Record<BmcImportRow['outcome'], { tone: Tone; label: string }> = {
  accepted: { tone: 'healthy', label: 'Diterima' },
  committed: { tone: 'healthy', label: 'Dibuat' },
  already_imported: { tone: 'unknown', label: 'Sudah terdaftar' },
  invalid: { tone: 'critical', label: 'Tidak valid' },
  identity_mismatch: { tone: 'warning', label: 'Identitas tidak cocok' },
  credential_required: { tone: 'warning', label: 'Perlu kredensial' }
}

const rowMessage: Record<string, string> = {
  device_not_found: 'Perangkat tidak ditemukan di site ini.',
  device_required: 'Isi asset_tag atau hostname.',
  ambiguous_device: 'Lebih dari satu perangkat cocok.',
  tag_hostname_differ: 'Asset tag dan hostname menunjuk ke perangkat yang berbeda.',
  site_mismatch: 'site_code berbeda dari site yang dipilih.',
  invalid_host: 'bmc_ip bukan alamat IP yang valid.',
  invalid_port: 'bmc_port harus 1 sampai 65535.',
  invalid_username: 'Username kosong atau tidak valid.',
  out_of_scope: 'Alamat di luar jaringan manajemen yang disetujui.',
  forbidden_address: 'Kelas alamat ini tidak diizinkan.',
  endpoint_exists: 'Perangkat sudah punya BMC dengan alamat lain. Ubah dari tab BMC perangkat.',
  host_port_in_use: 'Alamat dan port sudah dipakai perangkat lain.',
  duplicate_in_file: 'Alamat atau perangkat ini muncul lebih dari sekali di berkas.',
  pin_required: 'Kolom pin_sha256 wajib untuk mode sidik jari.',
  invalid_pin: 'pin_sha256 harus 64 digit heksadesimal.',
  pin_not_allowed: 'pin_sha256 tidak dipakai pada mode CA.',
  password_too_long: 'Password lebih dari 256 karakter.',
  bad_columns: 'Jumlah kolom pada baris ini tidak sesuai header.',
  device_archived: 'Perangkat sudah diarsipkan.'
}
export function rowMessageText(r: Pick<BmcImportRow, 'outcome' | 'message_code'>): string {
  if (r.outcome === 'credential_required') return 'Password kosong. Isi password unik untuk BMC ini; tidak ada tebakan otomatis.'
  if (r.outcome === 'already_imported') return 'Endpoint dengan alamat ini sudah ada; tidak dibuat ulang.'
  return r.message_code ? rowMessage[r.message_code] ?? r.message_code : NONE
}

const bmcErrors: Record<string, string> = {
  body_too_large: 'Berkas terlalu besar. Batasnya 10 MB.',
  too_many_rows: 'Berkas lebih dari 5.000 baris. Pecah menjadi beberapa berkas.',
  invalid_header: 'Baris pertama harus berisi kolom asset_tag, site_code, rack_code, hostname, bmc_ip, bmc_port, username, password (pin_sha256 opsional).',
  invalid_csv: 'Berkas bukan CSV yang valid.'
}
/** Error text with BMC-specific wording for upload limits. */
export function bmcErrorText(err: unknown): string {
  if (err instanceof ApiError && bmcErrors[err.code]) return bmcErrors[err.code]!
  return errorText(err)
}

const ipv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
/** Loose client check; the server validates scope and address class. */
export const looksLikeIP = (s: string) => ipv4.test(s) || (s.includes(':') && /^[0-9a-fA-F:.]+$/.test(s))

/** Strips colons and spaces; returns 64 lowercase hex digits or null. */
export function normalizePin(s: string): string | null {
  const v = s.replace(/[:\s]/g, '').toLowerCase()
  return /^[0-9a-f]{64}$/.test(v) && !/^0+$/.test(v) ? v : null
}

export function shortPin(pin: string | null | undefined): string {
  if (!pin) return NONE
  return pin.match(/.{2}/g)!.slice(0, 8).join(':') + '…'
}
