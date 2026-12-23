package collector

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/alerts"
	"invenio/backend/internal/store"
)

// Platform rules (ADR-0013): the application watches its own backups,
// partitions, disk and notification channels.
const (
	backupMaxAge     = 26 * time.Hour // one daily backup plus two hours
	retentionSlack   = 3              // days a raw partition may outlive its retention
	storageStale     = 10 * time.Minute
	vaultMaxSilence  = 5 * time.Minute // the API asks the vault every minute
	vaultCertNotice  = 30 * 24 * time.Hour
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
	sev, title := "warning", "Last backup failed"
	if overdue {
		sev, title = "critical", "Backup overdue"
	}
	add(global("backup_overdue", "", sev, title, overdue || in.LastResult == "failed", ev))

	if err := e.vaultConditions(ctx, q, add, global, now); err != nil {
		return err
	}

	sev, title = "warning", "Tomorrow's data partition is not ready"
	if !in.TodayOk {
		sev, title = "critical", "Today's data partition is missing"
	}
	add(global("partition_missing", "", sev, title, !in.TodayOk || !in.TomorrowOk, map[string]any{}))

	if e.opt.RawRetentionDays > 0 {
		ev := map[string]any{}
		late := false
		if in.OldestPartition.Valid {
			ev["oldest_day"] = in.OldestPartition.Time.Format("2006-01-02")
			late = in.OldestPartition.Time.Before(now.Truncate(24*time.Hour).AddDate(0, 0, -e.opt.RawRetentionDays-retentionSlack))
		}
		add(global("retention_stalled", "", "warning", "Old data cleanup delayed", late, ev))
	}

	vols, err := q.StorageStatus(ctx)
	if err != nil {
		return err
	}
	for _, v := range vols {
		free := float64(v.FreeBytes) / float64(v.TotalBytes)
		c := global("storage_low", v.Volume, "warning", "Low disk space: "+v.Volume, free < storageWarnFree,
			map[string]any{"volume": v.Volume, "free_bytes": v.FreeBytes, "total_bytes": v.TotalBytes, "observed_at": v.CheckedAt})
		c.ObservedAt = v.CheckedAt
		if free < storageCritFree {
			c.Severity, c.Title = "critical", "Critically low disk space: "+v.Volume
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
		add(global("notify_failed", ch.Channel, "warning", "Notification delivery failed: "+ch.Channel, bad, ev))
	}
	return nil
}

// vaultConditions judges what the API last learned from the credential vault
// (ADR-0018). The worker has no way to the vault itself. When the API is
// down nothing is known and nothing is concluded.
func (e *AlertEvaluator) vaultConditions(ctx context.Context, q *store.Queries, add func(alerts.Condition),
	global func(rule, scope, sev, title string, bad bool, ev map[string]any) alerts.Condition, now time.Time) error {
	v, err := q.GetVaultStatus(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	unknown := now.Sub(v.CheckedAt) > vaultMaxSilence
	put := func(c alerts.Condition) {
		if unknown {
			c.State = alerts.Unknown
		}
		add(c)
	}
	ev := map[string]any{}
	if v.LastOkAt != nil {
		ev["last_ok_at"] = *v.LastOkAt
	}
	down := v.LastOkAt == nil || v.CheckedAt.Sub(*v.LastOkAt) > vaultMaxSilence/2
	put(global("vault_unavailable", "", "critical", "Credential vault does not answer", down, ev))
	unknown = unknown || v.LastOkAt == nil || !v.LastOkAt.Equal(v.CheckedAt)

	put(global("vault_mismatch", "", "critical", "Vault and application disagree about credentials", v.Differences > 0, map[string]any{"count": v.Differences}))
	put(global("vault_refused", "", "warning", "Vault refused to release a password", v.RefusedLastHour > 0, map[string]any{"count": v.RefusedLastHour}))
	if v.CertExpiresAt != nil {
		left := v.CertExpiresAt.Sub(now)
		sev, title := "warning", "Vault certificate expires soon"
		if left <= 0 {
			sev, title = "critical", "Vault certificate expired"
		}
		put(global("vault_certificate", "", sev, title, left < vaultCertNotice, map[string]any{"expires_at": *v.CertExpiresAt}))
	}

	ev = map[string]any{}
	since := now
	if v.InstalledAt != nil {
		since = *v.InstalledAt
	}
	if v.LastBackupAt != nil {
		since = *v.LastBackupAt
		ev["last_backup_at"] = since
	}
	overdue := now.Sub(since) > backupMaxAge
	sev, title := "warning", "Last vault backup failed"
	if overdue {
		sev, title = "critical", "Vault backup overdue"
	}
	put(global("backup_overdue", "vault", sev, title, overdue || v.BackupFailed, ev))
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
