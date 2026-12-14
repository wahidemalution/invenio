package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"invenio/backend/internal/store"
)

// Platform status for operators (ADR-0013). It holds no secret, no address
// of a webhook beyond its host, and no file system path.

type backupDTO struct {
	StartedAt     time.Time  `json:"started_at"`
	FinishedAt    *time.Time `json:"finished_at"`
	Status        string     `json:"status"`
	FileName      *string    `json:"file_name"`
	SizeBytes     *int64     `json:"size_bytes"`
	SchemaVersion *int64     `json:"schema_version"`
	ErrorCode     *string    `json:"error_code"`
	Removed       bool       `json:"removed"`
}

type storageDTO struct {
	Volume     string    `json:"volume"`
	TotalBytes int64     `json:"total_bytes"`
	FreeBytes  int64     `json:"free_bytes"`
	CheckedAt  time.Time `json:"checked_at"`
}

type notifyChannelDTO struct {
	Channel       string     `json:"channel"`
	Enabled       bool       `json:"enabled"`
	Target        *string    `json:"target"`
	MinSeverity   string     `json:"min_severity"`
	Pending       int32      `json:"pending"`
	LastSuccessAt *time.Time `json:"last_success_at"`
	LastFailureAt *time.Time `json:"last_failure_at"`
	LastError     *string    `json:"last_error"`
}

type systemStatusDTO struct {
	SchemaVersion    int64              `json:"schema_version"`
	DatabaseBytes    int64              `json:"database_bytes"`
	LastGoodBackupAt *time.Time         `json:"last_good_backup_at"`
	Backups          []backupDTO        `json:"backups"`
	Storage          []storageDTO       `json:"storage"`
	Processes        []heartbeatDTO     `json:"processes"`
	PollLagSeconds   float64            `json:"poll_lag_seconds"`
	PollsOverdue     int32              `json:"polls_overdue"`
	AlertsCheckedAt  *time.Time         `json:"alerts_checked_at"`
	Samples          samplesDTO         `json:"samples"`
	Channels         []notifyChannelDTO `json:"channels"`
}

type samplesDTO struct {
	OldestDay     *string `json:"oldest_day"`
	TodayReady    bool    `json:"today_ready"`
	TomorrowReady bool    `json:"tomorrow_ready"`
}

func dayString(d pgtype.Date) *string {
	if !d.Valid {
		return nil
	}
	s := d.Time.Format("2006-01-02")
	return &s
}

func (a *api) getSystemStatus(w http.ResponseWriter, r *http.Request) {
	ctx, q := r.Context(), a.d.Auth.Queries()
	out := systemStatusDTO{Backups: []backupDTO{}, Storage: []storageDTO{}, Processes: []heartbeatDTO{}, Channels: []notifyChannelDTO{}}
	fail := func(err error) bool {
		if err != nil {
			a.internal(w, r, err)
		}
		return err != nil
	}
	var err error
	if out.SchemaVersion, err = store.CurrentSchemaVersion(ctx, a.d.Pool); fail(err) {
		return
	}
	info, err := q.SystemInfo(ctx)
	if fail(err) {
		return
	}
	out.DatabaseBytes = info.DatabaseBytes
	out.Samples = samplesDTO{OldestDay: dayString(info.OldestPartition), TodayReady: info.TodayOk, TomorrowReady: info.TomorrowOk}

	last, err := q.LastGoodBackup(ctx)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case fail(err):
		return
	default:
		out.LastGoodBackupAt = last.FinishedAt
	}
	runs, err := q.RecentBackups(ctx)
	if fail(err) {
		return
	}
	for _, b := range runs {
		out.Backups = append(out.Backups, backupDTO{StartedAt: b.StartedAt, FinishedAt: b.FinishedAt, Status: b.Status, FileName: b.FileName,
			SizeBytes: b.SizeBytes, SchemaVersion: b.SchemaVersion, ErrorCode: b.ErrorCode, Removed: b.RemovedAt != nil})
	}
	vols, err := q.StorageStatus(ctx)
	if fail(err) {
		return
	}
	for _, v := range vols {
		out.Storage = append(out.Storage, storageDTO{Volume: v.Volume, TotalBytes: v.TotalBytes, FreeBytes: v.FreeBytes, CheckedAt: v.CheckedAt})
	}
	beats, err := q.ListHeartbeats(ctx)
	if fail(err) {
		return
	}
	out.Processes = heartbeats(beats, time.Now())
	lag, err := q.PollLag(ctx)
	if fail(err) {
		return
	}
	out.PollLagSeconds, out.PollsOverdue = lag.LagSeconds, lag.Overdue
	checked, err := q.AlertEvaluatedAt(ctx)
	if fail(err) {
		return
	}
	if checked.Unix() > 0 {
		out.AlertsCheckedAt = &checked
	}

	chans, err := q.NotifyChannels(ctx)
	if fail(err) {
		return
	}
	counts, err := q.NotifyPendingCounts(ctx)
	if fail(err) {
		return
	}
	for _, c := range chans {
		d := notifyChannelDTO{Channel: c.Channel, Enabled: c.Enabled, Target: c.Target, MinSeverity: c.MinSeverity,
			LastSuccessAt: c.LastSuccessAt, LastFailureAt: c.LastFailureAt, LastError: c.LastError}
		for _, n := range counts {
			if n.Channel == c.Channel {
				d.Pending = n.Pending
			}
		}
		out.Channels = append(out.Channels, d)
	}
	writeJSON(w, http.StatusOK, out)
}

type testNotificationRequest struct {
	Channel string `json:"channel"`
}

type testNotificationDTO struct {
	ID        string  `json:"id"`
	Channel   string  `json:"channel"`
	Status    string  `json:"status"`
	LastError *string `json:"last_error"`
}

// testNotification queues one message; the worker sends it.
func (a *api) testNotification(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	var req testNotificationRequest
	if !decode(w, r, &req) {
		return
	}
	chans, err := a.d.Auth.Queries().NotifyChannels(r.Context())
	if err != nil {
		a.internal(w, r, err)
		return
	}
	enabled := false
	for _, c := range chans {
		enabled = enabled || (c.Channel == req.Channel && c.Enabled)
	}
	if !enabled {
		WriteError(w, r, http.StatusConflict, "channel_disabled", "This notification channel is not configured.", nil)
		return
	}
	if !a.sensitive.Allow("notify-test:" + p.UserID.String()) {
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again later.", nil)
		return
	}
	var id int64
	err = pgx.BeginFunc(r.Context(), a.d.Pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		var err error
		if id, err = q.InsertTestNotification(r.Context(), store.InsertTestNotificationParams{Channel: req.Channel, RequestedBy: &p.UserID}); err != nil {
			return err
		}
		return a.recordAudit(r, q, "system.notification_test", "notify_channel", uuid.Nil, nil, map[string]any{"channel": req.Channel})
	})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, testNotificationDTO{ID: strconv.FormatInt(id, 10), Channel: req.Channel, Status: "pending"})
}

func (a *api) getTestNotification(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(chi.URLParam(r, "notificationID"), 10, 64)
	if err != nil {
		notFound(w, r)
		return
	}
	n, err := a.d.Auth.Queries().GetNotification(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, testNotificationDTO{ID: strconv.FormatInt(n.ID, 10), Channel: n.Channel, Status: n.Status, LastError: n.LastError})
}
