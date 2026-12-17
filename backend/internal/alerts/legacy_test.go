package alerts

import "testing"

func TestDisplayTitle(t *testing.T) {
	for _, c := range []struct{ rule, title, want string }{
		// One known legacy title per rule; the suffix is kept as stored.
		{"collector_offline", "Collector tidak aktif", "Collector offline"},
		{"poll_lag", "Polling tertunda", "Polling delayed"},
		{"bmc_auth_failed", "Kredensial BMC ditolak: srv-01", "BMC credentials rejected: srv-01"},
		{"bmc_tls_failed", "Sertifikat BMC tidak cocok: srv-01", "BMC certificate mismatch: srv-01"},
		{"bmc_unreachable", "BMC tidak menjawab: app-01", "BMC unreachable: app-01"},
		{"data_stale", "Data basi: app-01", "Stale data: app-01"},
		{"component_critical", "Komponen kritis: jkt-db-01 DIMM_A2", "Critical component: jkt-db-01 DIMM_A2"},
		{"component_warning", "Komponen peringatan: jkt-db-01 PSU.Slot.1", "Component warning: jkt-db-01 PSU.Slot.1"},
		{"component_missing", "Komponen diduga hilang: jkt-db-01 Disk.Bay.0", "Component suspected missing: jkt-db-01 Disk.Bay.0"},
		{"inlet_temperature", "Suhu inlet tinggi: srv-02", "High inlet temperature: srv-02"},
		{"backup_overdue", "Backup terakhir gagal", "Last backup failed"},
		{"backup_overdue", "Backup terlambat", "Backup overdue"},
		{"partition_missing", "Partisi data besok belum dibuat", "Tomorrow's data partition is not ready"},
		{"partition_missing", "Partisi data hari ini tidak ada", "Today's data partition is missing"},
		{"retention_stalled", "Pembersihan data lama tertunda", "Old data cleanup delayed"},
		{"storage_low", "Ruang disk database menipis", "Low disk space: database"},
		{"storage_low", "Ruang disk database hampir habis", "Critically low disk space: database"},
		{"notify_failed", "Notifikasi webhook gagal dikirim", "Notification delivery failed: webhook"},
		// An Indonesian device name is user data and stays.
		{"component_critical", "Komponen kritis: server-gudang-lantai-2 DIMM_A1", "Critical component: server-gudang-lantai-2 DIMM_A1"},
		{"bmc_unreachable", "BMC tidak menjawab: Komponen kritis: x", "BMC unreachable: Komponen kritis: x"},
		// New English titles are unchanged.
		{"component_critical", "Critical component: db-01 DIMM_A2", "Critical component: db-01 DIMM_A2"},
		{"collector_offline", "Collector offline", "Collector offline"},
		{"storage_low", "Low disk space: database", "Low disk space: database"},
		// Unknown or custom titles are unchanged, also with a known word in them.
		{"component_critical", "Komponen kritis", "Komponen kritis"},
		{"component_critical", "Komponen kritis: ", "Komponen kritis: "},
		{"component_critical", "komponen kritis: db-01", "komponen kritis: db-01"},
		{"component_critical", "Perhatian: Komponen kritis: db-01", "Perhatian: Komponen kritis: db-01"},
		{"storage_low", "Ruang disk  menipis", "Ruang disk  menipis"},
		{"storage_low", "Ruang disk database menipis sekali", "Ruang disk database menipis sekali"},
		{"custom_rule", "Data basi: app-01", "Data basi: app-01"},
		// A template only matches its own rule when the rule is known.
		{"data_stale", "Komponen kritis: db-01 DIMM_A2", "Komponen kritis: db-01 DIMM_A2"},
		{"collector_offline", "Polling tertunda", "Polling tertunda"},
		// Without a rule (a queued notification) any known template matches.
		{"", "Backup terlambat", "Backup overdue"},
		{"", "Komponen kritis: db-01 DIMM_A2", "Critical component: db-01 DIMM_A2"},
		{"", "Notifikasi email gagal dikirim", "Notification delivery failed: email"},
		{"", "Sesuatu yang lain", "Sesuatu yang lain"},
		{"", "", ""},
	} {
		if got := DisplayTitle(c.rule, c.title); got != c.want {
			t.Errorf("DisplayTitle(%q, %q) = %q, want %q", c.rule, c.title, got, c.want)
		}
	}
}

func TestDisplayAutoReason(t *testing.T) {
	for in, want := range map[string]string{
		"Pemantauan BMC dihentikan":    "BMC monitoring stopped",
		"Kanal notifikasi dimatikan":   "Notification channel disabled",
		"BMC monitoring stopped":       "BMC monitoring stopped",
		"pemantauan BMC dihentikan":    "pemantauan BMC dihentikan",
		"Pemantauan BMC dihentikan.":   "Pemantauan BMC dihentikan.",
		"Sudah diganti DIMM-nya":       "Sudah diganti DIMM-nya",
		"Replaced the DIMM, verified.": "Replaced the DIMM, verified.",
	} {
		if got := DisplayAutoReason(in); got != want {
			t.Errorf("DisplayAutoReason(%q) = %q, want %q", in, got, want)
		}
	}
}
