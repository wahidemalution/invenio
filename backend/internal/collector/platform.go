package collector

import (
	"context"
	"time"

	"invenio/backend/internal/alerts"
	"invenio/backend/internal/store"
)

// Platform rules (ADR-0013): the application watches its own backups,
// partitions, disk and notification channels.
const (
	backupMaxAge     = 26 * time.Hour // one daily backup plus two hours
	retentionSlack   = 3              // days a raw partition may outlive its retention
	storageStale     = 10 * time.Minute
	storageWarnFree  = 0.15
	storageCritFree  = 0.07
	storageClearFree = 0.17
)

func (e *AlertEvaluator) platformConditions(ctx context.Context, q *store.Queries, add func(alerts.Condition), now time.Time) error {
	in, err := q.PlatformInputs(ctx)
	if err != nil {
		return err
	}
	global := func(rule, scope, sev, title string, bad bool, ev map[string]any) alerts.Condition {
		c := alerts.Condition{Key: alerts.Key{Rule: rule, Scope: scope}, State: alerts.Healthy, Severity: sev, Title: title, ObservedAt: now, Evidence: ev}
		if bad {
			c.State = alerts.Bad
		}
		return c
	}

	// A new installation has a day to make its first backup.
	since, ev := in.InstalledAt, map[string]any{}
	if in.LastBackupAt.Unix() > 0 {
		since = in.LastBackupAt
		ev["last_backup_at"] = in.LastBackupAt
	}
	if in.LastResult == "failed" {
		ev["error_code"] = in.LastError
	}
	overdue := now.Sub(since) > backupMaxAge
	sev, title := "warning", "Backup terakhir gagal"
	if overdue {
		sev, title = "critical", "Backup terlambat"
	}
	add(global("backup_overdue", "", sev, title, overdue || in.LastResult == "failed", ev))

	sev, title = "warning", "Partisi data besok belum dibuat"
	if !in.TodayOk {
		sev, title = "critical", "Partisi data hari ini tidak ada"
	}
	add(global("partition_missing", "", sev, title, !in.TodayOk || !in.TomorrowOk, map[string]any{}))

	if e.opt.RawRetentionDays > 0 {
		ev := map[string]any{}
		late := false
		if in.OldestPartition.Valid {
			ev["oldest_day"] = in.OldestPartition.Time.Format("2006-01-02")
			late = in.OldestPartition.Time.Before(now.Truncate(24*time.Hour).AddDate(0, 0, -e.opt.RawRetentionDays-retentionSlack))
		}
		add(global("retention_stalled", "", "warning", "Pembersihan data lama tertunda", late, ev))
	}

	vols, err := q.StorageStatus(ctx)
	if err != nil {
		return err
	}
	for _, v := range vols {
		free := float64(v.FreeBytes) / float64(v.TotalBytes)
		c := global("storage_low", v.Volume, "warning", "Ruang disk "+v.Volume+" menipis", free < storageWarnFree,
			map[string]any{"volume": v.Volume, "free_bytes": v.FreeBytes, "total_bytes": v.TotalBytes, "observed_at": v.CheckedAt})
		c.ObservedAt = v.CheckedAt
		if free < storageCritFree {
			c.Severity, c.Title = "critical", "Ruang disk "+v.Volume+" hampir habis"
		}
		// Between the limits, or not measured lately: no conclusion.
		if (free >= storageWarnFree && free < storageClearFree) || now.Sub(v.CheckedAt) > storageStale {
			c.State = alerts.Unknown
		}
		add(c)
	}

	chans, err := q.NotifyChannels(ctx)
	if err != nil {
		return err
	}
	for _, ch := range chans {
		if !ch.Enabled {
			continue // enqueue ends its alert
		}
		bad := ch.LastFailureAt != nil && (ch.LastSuccessAt == nil || ch.LastFailureAt.After(*ch.LastSuccessAt))
		ev := map[string]any{"channel": ch.Channel}
		if bad && ch.LastError != nil {
			ev["error_code"] = *ch.LastError
		}
		add(global("notify_failed", ch.Channel, "warning", "Notifikasi "+ch.Channel+" gagal dikirim", bad, ev))
	}
	return nil
}

// enqueue puts new and finished alerts into the outbox of every enabled
// channel, in the transaction that changed them.
func (e *AlertEvaluator) enqueue(ctx context.Context, q *store.Queries) error {
	chans, err := q.NotifyChannels(ctx)
	if err != nil {
		return err
	}
	for _, ch := range chans {
		if !ch.Enabled {
			if _, err := q.ResolveDisabledChannelAlerts(ctx, ch.Channel); err != nil {
				return err
			}
			continue
		}
		if _, err := q.EnqueueOpened(ctx, store.EnqueueOpenedParams{Channel: ch.Channel, MinSeverity: ch.MinSeverity}); err != nil {
			return err
		}
		if _, err := q.EnqueueResolved(ctx, ch.Channel); err != nil {
			return err
		}
	}
	return nil
}
