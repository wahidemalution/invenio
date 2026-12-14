# invenio
DCIM For Good People

Platform DCIM/IPAM internal: inventaris rack dan perangkat, IPAM, monitoring perangkat keras lewat Redfish (hanya baca, tanpa kontrol daya). Spesifikasi lengkap ada di [`DCIM-IPAM-Greenfield-Implementation-Plan.md`](DCIM-IPAM-Greenfield-Implementation-Plan.md); progres per milestone ada di [`docs/progress.md`](docs/progress.md).

## Menjalankan aplikasi

Kebutuhan: Docker Engine dengan Compose v2. Semua build, migrasi, dan test berjalan di container.

```sh
scripts/dev.sh
```

Buka <https://localhost:9443> lalu terima sertifikat pengembangan lokal. Saat pertama kali dijalankan, skrip membuat secret dan kunci acak di `.secrets/` (tidak ikut di-commit).

Buat administrator pertama (hanya bisa sekali, password dibaca dari stdin):

```sh
docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username admin -display "Nama Admin"
```

Saat login pertama, password wajib diganti. Detail dan cadangan kunci: [`docs/runbooks/first-admin-and-keys.md`](docs/runbooks/first-admin-and-keys.md).

Hentikan dengan `docker compose down`.

Ingin melihat-lihat dulu dengan data contoh? Jalankan `scripts/demo.sh`, lalu buka <https://localhost:9444>.

## Backup

Container `backup` membuat salinan terenkripsi setiap hari. Keadaannya terlihat di **Pengaturan → Sistem**.

```sh
scripts/backup.sh now        # backup sekarang
scripts/restore-drill.sh     # buktikan backup terakhir bisa dipulihkan (sekitar 1 menit)
```

Simpan `.secrets/backup_identity.txt` dan berkas kunci di luar komputer ini. Tanpa itu backup tidak bisa dibuka. Panduan: [`docs/runbooks/backup-restore.md`](docs/runbooks/backup-restore.md).

## Test

```sh
scripts/test.sh        # Go unit + integrasi PostgreSQL + frontend (dibatasi 2 CPU / 2 GB RAM)
scripts/test-e2e.sh    # stack lengkap + Playwright
scripts/test-prod.sh   # paket produksi di loopback, dengan webhook tiruan
```

Jika `make` terpasang, target yang sama tersedia: `make dev`, `make test`, `make test-e2e`.

## Dokumentasi

- [`AGENTS.md`](AGENTS.md): aturan kerja untuk coding agent
- [`docs/architecture.md`](docs/architecture.md): arsitektur yang sudah diimplementasikan
- [`docs/adr/`](docs/adr/): keputusan arsitektur dan deviasi dari rencana
- [`docs/runbooks/`](docs/runbooks/): prosedur operasional
- [`docs/compatibility-matrix.md`](docs/compatibility-matrix.md): perangkat keras yang sudah diverifikasi
- [`docs/permission-matrix.md`](docs/permission-matrix.md): siapa boleh melakukan apa
- [`docs/security-review.md`](docs/security-review.md): hasil tinjauan keamanan
- [`docs/load-report.md`](docs/load-report.md): hasil uji beban dan ukuran server
- [`docs/release-checklist.md`](docs/release-checklist.md): langkah sebelum dan saat mulai memakai server asli

## Mockup

Prototipe antarmuka DCIM/IPAM berada di [`mockup/`](mockup/). Prototipe memakai data demo dan menyimpan perubahan inventaris di browser. Tampilan aplikasi mengikuti mockup ini.

```sh
cd mockup
npm ci
npm run dev
```

Jalankan `npm run build` dari `mockup/` untuk menghasilkan build statis di `mockup/dist/`.
