import { ApiError } from '@/api/client'

// UI text is Indonesian (ADR-0002). API codes are stable English identifiers;
// server messages are English and are not shown directly.
const byCode: Record<string, string> = {
  invalid_credentials: 'Username atau password salah, atau akun sedang dikunci sementara.',
  invalid_code: 'Kode salah atau sudah pernah dipakai.',
  rate_limited: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.',
  csrf_invalid: 'Permintaan tidak dapat diverifikasi. Muat ulang halaman.',
  origin_rejected: 'Permintaan ditolak karena asal halaman tidak diizinkan.',
  unauthenticated: 'Sesi berakhir. Masuk lagi untuk melanjutkan.',
  forbidden: 'Anda tidak memiliki izin untuk tindakan ini.',
  mfa_required: 'Selesaikan verifikasi dua langkah terlebih dahulu.',
  password_change_required: 'Ganti password Anda terlebih dahulu.',
  mfa_already_enabled: 'Verifikasi dua langkah sudah aktif.',
  mfa_setup_missing: 'Mulai ulang pengaturan verifikasi dua langkah.',
  username_taken: 'Username sudah dipakai.',
  grant_exists: 'Peran ini sudah diberikan dengan cakupan yang sama.',
  cannot_disable_self: 'Anda tidak dapat menonaktifkan akun sendiri.',
  site_code_taken: 'Kode site sudah dipakai.',
  not_found: 'Data tidak ditemukan.',
  network_error: 'Server tidak dapat dihubungi.',
  internal_error: 'Terjadi kesalahan di server.'
}

const byField: Record<string, string> = {
  new_password: 'Password baru harus 12 sampai 256 karakter dan berbeda dari password lama.',
  temporary_password: 'Password sementara harus 12 sampai 256 karakter.',
  username: 'Username 2 sampai 64 karakter: huruf kecil, angka, titik, garis bawah, tanda hubung.',
  display_name: 'Nama tampilan wajib diisi, maksimal 200 karakter.',
  role_key: 'Peran tidak dikenal.',
  site_id: 'Site tidak valid.'
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const fieldText = err.field ? byField[err.field] : undefined
    if (err.code === 'validation_failed' && fieldText) return fieldText
    const text = byCode[err.code] ?? `Permintaan gagal (${err.code}).`
    return err.requestId && err.status >= 500 ? `${text} ID permintaan: ${err.requestId}` : text
  }
  return 'Terjadi kesalahan yang tidak terduga.'
}

export const PASSWORD_HINT = 'Minimal 12 karakter. Kalimat panjang lebih mudah diingat daripada simbol acak.'
