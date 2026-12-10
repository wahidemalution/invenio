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
  stale_version: 'Data ini sudah diubah orang lain. Muat ulang halaman untuk melihat versi terbaru; isian Anda tetap di formulir.',
  rack_occupied: 'Unit rack yang diminta sudah terisi.',
  rack_out_of_bounds: 'Posisi berada di luar tinggi rack.',
  rack_has_occupancy: 'Tinggi rack tidak bisa lebih kecil dari unit yang masih terisi perangkat atau reservasi.',
  rack_not_empty: 'Rack masih berisi perangkat atau reservasi aktif. Lepaskan semuanya sebelum mengarsipkan rack.',
  rack_archived: 'Rack sudah diarsipkan dan tidak bisa diubah.',
  placement_release_required: 'Perangkat masih terpasang di rack. Centang konfirmasi pelepasan penempatan untuk melanjutkan.',
  face_not_allowed: 'Sisi ini tidak diizinkan. Site ini mewajibkan perangkat memakai kedua sisi, atau tipe perangkat ini berkedalaman penuh.',
  site_mismatch: 'Rack berada di site yang berbeda dari site perangkat.',
  device_not_rackable: 'Perangkat 0U atau non-rack tidak dapat dipasang di unit rack.',
  device_not_placed: 'Perangkat ini belum terpasang di rack.',
  device_archived: 'Perangkat sudah diarsipkan dan tidak bisa diubah.',
  device_type_in_use: 'Tinggi U dan kedalaman terkunci karena masih ada perangkat aktif bertipe ini.',
  reservation_not_active: 'Reservasi ini sudah tidak aktif.',
  room_code_taken: 'Kode ruangan sudah dipakai di site ini.',
  rack_code_taken: 'Kode rack sudah dipakai di ruangan ini.',
  asset_tag_taken: 'Asset tag sudah dipakai perangkat lain.',
  serial_taken: 'Nomor seri terverifikasi ini sudah dipakai perangkat lain dari produsen yang sama.',
  device_name_taken: 'Nama perangkat sudah dipakai di site ini.',
  device_type_taken: 'Produsen ini sudah punya tipe perangkat dengan model yang sama.',
  import_already_committed: 'Impor ini sudah diterapkan.',
  import_expired: 'Pratinjau impor sudah kedaluwarsa. Unggah berkas lagi.',
  body_too_large: 'Berkas terlalu besar. Batasnya 1 MiB dan 500 baris.',
  unsupported_media_type: 'Format berkas tidak didukung. Gunakan CSV.',
  invalid_json: 'Isi permintaan tidak valid.',
  unavailable: 'Layanan sementara tidak tersedia. Coba lagi sebentar lagi.',
  device_has_cables: 'Perangkat masih punya kabel terpasang. Lepas semua kabelnya dulu.',
  interface_connected: 'Antarmuka ini sudah punya kabel. Lepas kabelnya dulu.',
  interface_name_taken: 'Nama antarmuka sudah dipakai di perangkat ini.',
  cable_label_taken: 'Label kabel sudah dipakai kabel lain di site ini.',
  cable_cross_site: 'Kedua antarmuka harus berada pada perangkat di site yang sama.',
  lanes_in_use: 'Sisi rack masih dipakai perangkat lain.',
  network_error: 'Server tidak dapat dihubungi.',
  internal_error: 'Terjadi kesalahan di server.'
}

const byField: Record<string, string> = {
  new_password: 'Password baru harus 12 sampai 256 karakter dan berbeda dari password lama.',
  temporary_password: 'Password sementara harus 12 sampai 256 karakter.',
  username: 'Username 2 sampai 64 karakter: huruf kecil, angka, titik, garis bawah, tanda hubung.',
  display_name: 'Nama tampilan wajib diisi, maksimal 200 karakter.',
  role_key: 'Peran tidak dikenal.',
  site_id: 'Site tidak valid.',
  face: 'Sisi harus depan, belakang, atau penuh.',
  expires_at: 'Waktu kedaluwarsa harus di masa depan.',
  name: 'Nama wajib diisi dan tidak melebihi batas panjang.',
  code: 'Kode wajib diisi dan memakai huruf besar, angka, atau tanda hubung.',
  height_u: 'Tinggi U harus bilangan bulat dalam rentang yang diizinkan.',
  start_u: 'U awal harus bilangan bulat mulai dari 1.',
  reason: 'Alasan wajib diisi, maksimal 500 karakter.',
  rated_power_w: 'Rating daya harus bilangan bulat positif.',
  timezone: 'Zona waktu tidak dikenal.',
  interface_templates: 'Template antarmuka tidak valid. Nama harus unik dalam satu tipe.',
  category: 'Kategori tidak dikenal.',
  depth: 'Kedalaman harus penuh atau setengah.',
  model: 'Model wajib diisi, maksimal 200 karakter.',
  notes: 'Catatan terlalu panjang.',
  status: 'Status tidak valid.',
  file: 'Berkas CSV tidak valid.',
  asset_tag: 'Asset tag maksimal 64 karakter.',
  serial_number: 'Nomor seri maksimal 128 karakter, dan wajib ada jika ditandai terverifikasi.',
  serial_verified: 'Nomor seri harus diisi sebelum ditandai terverifikasi.',
  lifecycle: 'Siklus hidup harus direncanakan, aktif, atau pemeliharaan.',
  owner_label: 'Pemilik maksimal 200 karakter.',
  mounting_note: 'Catatan pemasangan maksimal 500 karakter.',
  mac_address: 'Alamat MAC tidak valid. Contoh: aa:bb:cc:dd:ee:ff.',
  speed_mbps: 'Kecepatan harus bilangan bulat positif dalam Mbps.',
  label: 'Label maksimal 100 karakter.',
  description: 'Deskripsi maksimal 200 karakter.',
  kind: 'Jenis antarmuka tidak dikenal.',
  idempotency_key: 'Kunci idempotensi tidak valid.'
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
