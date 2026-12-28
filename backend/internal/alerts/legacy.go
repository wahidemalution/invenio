package alerts

import "strings"

// Alerts written before ADR-0015 keep the Indonesian title and automatic
// reason the worker stored then. The database is not rewritten; these
// helpers show the known generated wording in English when an alert is read
// or sent. Only the exact templates below match: any other text, such as a
// reason an operator typed, is returned unchanged, and the dynamic part
// (device name, slot, volume, channel) is kept verbatim.

// legacyTitle is one generated title: before + X + after is now en + X,
// where X is not empty. Exact titles have no dynamic part.
type legacyTitle struct {
	rule, before, after, en string
	dynamic                 bool
}

var legacyTitles = []legacyTitle{
	{rule: "collector_offline", before: "Collector tidak aktif", en: "Collector offline"},
	{rule: "poll_lag", before: "Polling tertunda", en: "Polling delayed"},
	{rule: "bmc_auth_failed", before: "Kredensial BMC ditolak: ", en: "BMC credentials rejected: ", dynamic: true},
	{rule: "bmc_tls_failed", before: "Sertifikat BMC tidak cocok: ", en: "BMC certificate mismatch: ", dynamic: true},
	{rule: "bmc_unreachable", before: "BMC tidak menjawab: ", en: "BMC unreachable: ", dynamic: true},
	{rule: "data_stale", before: "Data basi: ", en: "Stale data: ", dynamic: true},
	{rule: "component_critical", before: "Komponen kritis: ", en: "Critical component: ", dynamic: true},
	{rule: "component_warning", before: "Komponen peringatan: ", en: "Component warning: ", dynamic: true},
	{rule: "component_missing", before: "Komponen diduga hilang: ", en: "Component suspected missing: ", dynamic: true},
	{rule: "inlet_temperature", before: "Suhu inlet tinggi: ", en: "High inlet temperature: ", dynamic: true},
	{rule: "backup_overdue", before: "Backup terakhir gagal", en: "Last backup failed"},
	{rule: "backup_overdue", before: "Backup terlambat", en: "Backup overdue"},
	{rule: "partition_missing", before: "Partisi data besok belum dibuat", en: "Tomorrow's data partition is not ready"},
	{rule: "partition_missing", before: "Partisi data hari ini tidak ada", en: "Today's data partition is missing"},
	{rule: "retention_stalled", before: "Pembersihan data lama tertunda", en: "Old data cleanup delayed"},
	{rule: "storage_low", before: "Ruang disk ", after: " menipis", en: "Low disk space: ", dynamic: true},
	{rule: "storage_low", before: "Ruang disk ", after: " hampir habis", en: "Critically low disk space: ", dynamic: true},
	{rule: "notify_failed", before: "Notifikasi ", after: " gagal dikirim", en: "Notification delivery failed: ", dynamic: true},
}

// DisplayTitle returns title in English when it is a known title the worker
// generated in Indonesian for rule; otherwise title itself. An empty rule
// (a notification row carries none) accepts the template of any rule.
func DisplayTitle(rule, title string) string {
	for _, l := range legacyTitles {
		if rule != "" && l.rule != rule {
			continue
		}
		if !l.dynamic {
			if title == l.before {
				return l.en
			}
			continue
		}
		rest, ok := strings.CutPrefix(title, l.before)
		if !ok {
			continue
		}
		if l.after != "" {
			if rest, ok = strings.CutSuffix(rest, l.after); !ok {
				continue
			}
		}
		if rest == "" {
			continue
		}
		return l.en + rest
	}
	return title
}

// legacyAutoReasons are the reasons the worker wrote when it resolved an
// alert by itself (resolution "auto", history without an actor).
var legacyAutoReasons = map[string]string{
	"Pemantauan BMC dihentikan":  "BMC monitoring stopped",
	"Kanal notifikasi dimatikan": "Notification channel disabled",
}

// DisplayAutoReason returns an automatic resolve reason in English. Call it
// only for text the worker wrote (resolution "auto", or a "resolved"
// history entry without an actor); people's reasons are never translated.
func DisplayAutoReason(reason string) string {
	if en, ok := legacyAutoReasons[reason]; ok {
		return en
	}
	return reason
}
