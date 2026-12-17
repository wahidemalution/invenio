package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/alerts"
	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

// Alerts and maintenance windows (ADR-0009). The worker opens and resolves
// alerts; people acknowledge them, resolve them with a reason and plan
// windows.

type alertDTO struct {
	ID             string     `json:"id"`
	Rule           string     `json:"rule"`
	SiteID         *uuid.UUID `json:"site_id"`
	DeviceID       *uuid.UUID `json:"device_id"`
	DeviceName     *string    `json:"device_name"`
	Scope          string     `json:"scope"`
	Severity       string     `json:"severity"`
	Status         string     `json:"status"`
	Title          string     `json:"title"`
	OpenedAt       time.Time  `json:"opened_at"`
	LastSeenAt     time.Time  `json:"last_seen_at"`
	AcknowledgedAt *time.Time `json:"acknowledged_at"`
	ResolvedAt     *time.Time `json:"resolved_at"`
	Resolution     *string    `json:"resolution"`
	SuppressedBy   *uuid.UUID `json:"suppressed_by"`
}

type alertHistoryDTO struct {
	At    time.Time `json:"at"`
	Kind  string    `json:"kind"`
	Actor *string   `json:"actor"`
	Note  *string   `json:"note"`
}

type alertDetailDTO struct {
	alertDTO
	Evidence       json.RawMessage   `json:"evidence"`
	LastObservedAt *time.Time        `json:"last_observed_at"`
	AcknowledgedBy *string           `json:"acknowledged_by"`
	ResolvedBy     *string           `json:"resolved_by"`
	ResolveReason  *string           `json:"resolve_reason"`
	History        []alertHistoryDTO `json:"history"`
}

func (a *api) listAlerts(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	site, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	dev, ok := a.siteFilter(w, r, "device_id")
	if !ok {
		return
	}
	status := r.URL.Query().Get("status")
	switch status {
	case "":
		status = "active"
	case "active", "resolved", "all":
	default:
		invalid(w, r, "status", "Must be active, resolved or all.")
		return
	}
	var sev *string
	if v := r.URL.Query().Get("severity"); v != "" {
		if v != "critical" && v != "warning" {
			invalid(w, r, "severity", "Must be critical or warning.")
			return
		}
		sev = &v
	}
	at, after, ok := timeCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListAlerts(r.Context(), store.ListAlertsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites),
		SiteID: site, DeviceID: dev, Severity: sev, Status: status, AfterAt: at, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[alertDTO]{Items: []alertDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			out.NextCursor = nextTimeCursor(rows[i-1].OpenedAt, rows[i-1].ID)
			break
		}
		out.Items = append(out.Items, alertDTO{ID: m.ID.String(), Rule: m.Rule, SiteID: m.SiteID, DeviceID: m.DeviceID, DeviceName: m.DeviceName,
			Scope: m.Scope, Severity: m.Severity, Status: m.Status, Title: alerts.DisplayTitle(m.Rule, m.Title), OpenedAt: m.OpenedAt, LastSeenAt: m.LastSeenAt,
			AcknowledgedAt: m.AcknowledgedAt, ResolvedAt: m.ResolvedAt, Resolution: m.Resolution, SuppressedBy: m.SuppressedBy})
	}
	writeJSON(w, http.StatusOK, out)
}

// canOn reports whether p holds perm on site; a global object (nil site)
// needs the permission on any site.
func canOn(p *auth.Principal, perm auth.Permission, site *uuid.UUID) bool {
	if site == nil {
		return !p.ScopeFor(perm).Empty()
	}
	return p.Can(perm, *site)
}

// loadAlert resolves an alert the caller may see; others get 404.
func (a *api) loadAlert(w http.ResponseWriter, r *http.Request) (store.GetAlertRow, bool) {
	id, ok := parseID(w, r, "alertID")
	if !ok {
		return store.GetAlertRow{}, false
	}
	m, err := a.d.Auth.Queries().GetAlert(r.Context(), id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		a.internal(w, r, err)
		return m, false
	}
	_, p := authFrom(r.Context())
	if err != nil || !canOn(p, auth.PermMonitoringRead, m.SiteID) {
		notFound(w, r)
		return m, false
	}
	return m, true
}

func (a *api) writeAlert(w http.ResponseWriter, r *http.Request, m store.GetAlertRow) {
	hist, err := a.d.Auth.Queries().AlertHistory(r.Context(), m.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := alertDetailDTO{alertDTO: alertDTO{ID: m.ID.String(), Rule: m.Rule, SiteID: m.SiteID, DeviceID: m.DeviceID, DeviceName: m.DeviceName,
		Scope: m.Scope, Severity: m.Severity, Status: m.Status, Title: alerts.DisplayTitle(m.Rule, m.Title), OpenedAt: m.OpenedAt, LastSeenAt: m.LastSeenAt,
		AcknowledgedAt: m.AcknowledgedAt, ResolvedAt: m.ResolvedAt, Resolution: m.Resolution, SuppressedBy: m.SuppressedBy},
		Evidence: m.Evidence, LastObservedAt: m.LastObservedAt, AcknowledgedBy: m.AcknowledgedByName, ResolvedBy: m.ResolvedByName,
		ResolveReason: m.ResolveReason, History: []alertHistoryDTO{}}
	// Reasons the worker wrote before ADR-0015 are shown in English; a
	// person's reason is never touched.
	if m.ResolveReason != nil && m.Resolution != nil && *m.Resolution == "auto" {
		en := alerts.DisplayAutoReason(*m.ResolveReason)
		out.ResolveReason = &en
	}
	for _, h := range hist {
		note := h.Note
		if note != nil && h.Kind == "resolved" && h.Actor == nil {
			en := alerts.DisplayAutoReason(*note)
			note = &en
		}
		out.History = append(out.History, alertHistoryDTO{At: h.At, Kind: h.Kind, Actor: h.Actor, Note: note})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) getAlert(w http.ResponseWriter, r *http.Request) {
	if m, ok := a.loadAlert(w, r); ok {
		a.writeAlert(w, r, m)
	}
}

// changeAlert runs one operator transition with its history and audit row.
func (a *api) changeAlert(w http.ResponseWriter, r *http.Request, m store.GetAlertRow, kind, action, conflict, msg string, note *string,
	update func(q *store.Queries, actor uuid.UUID) (int64, error)) {
	_, p := authFrom(r.Context())
	err := a.inTx(r, func(q *store.Queries) error {
		n, err := update(q, p.UserID)
		if err != nil {
			return err
		}
		if n == 0 {
			return conflictErr(conflict, msg, nil)
		}
		if err := q.InsertAlertHistory(r.Context(), store.InsertAlertHistoryParams{AlertID: m.ID, Kind: kind, ActorID: &p.UserID, Note: note}); err != nil {
			return err
		}
		return a.recordAudit(r, q, action, "alert", m.ID, m.SiteID, map[string]any{"rule": m.Rule, "scope": m.Scope})
	})
	var te *txError
	if errors.As(err, &te) {
		WriteError(w, r, te.status, te.code, te.message, te.details)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	cur, err := a.d.Auth.Queries().GetAlert(r.Context(), m.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	a.writeAlert(w, r, cur)
}

func (a *api) ackAlert(w http.ResponseWriter, r *http.Request) {
	m, ok := a.loadAlert(w, r)
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	if !canOn(p, auth.PermAlertsAck, m.SiteID) {
		a.deny(w, r, auth.PermAlertsAck, m.SiteID)
		return
	}
	var body struct {
		Note *string `json:"note"`
	}
	if !decode(w, r, &body) {
		return
	}
	note := trimmedOrNil(body.Note)
	if note != nil && utf8.RuneCountInString(*note) > 500 {
		invalid(w, r, "note", "Must be at most 500 characters.")
		return
	}
	a.changeAlert(w, r, m, "acknowledged", "alert.acknowledged", "alert_not_open", "The alert is not open.", note,
		func(q *store.Queries, actor uuid.UUID) (int64, error) {
			return q.AckAlert(r.Context(), store.AckAlertParams{ID: m.ID, Actor: &actor})
		})
}

func alertReason(w http.ResponseWriter, r *http.Request, s string) (string, bool) {
	s = strings.TrimSpace(s)
	if n := utf8.RuneCountInString(s); n < 3 || n > 500 {
		invalid(w, r, "reason", "Give a reason of 3 to 500 characters.")
		return "", false
	}
	return s, true
}

func (a *api) resolveAlert(w http.ResponseWriter, r *http.Request) {
	m, ok := a.loadAlert(w, r)
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	if !canOn(p, auth.PermAlertsAck, m.SiteID) {
		a.deny(w, r, auth.PermAlertsAck, m.SiteID)
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	if !decode(w, r, &body) {
		return
	}
	reason, ok := alertReason(w, r, body.Reason)
	if !ok {
		return
	}
	a.changeAlert(w, r, m, "resolved", "alert.resolved", "alert_resolved", "The alert is already resolved.", &reason,
		func(q *store.Queries, actor uuid.UUID) (int64, error) {
			return q.ResolveAlertManual(r.Context(), store.ResolveAlertManualParams{ID: m.ID, Actor: &actor, Reason: &reason})
		})
}

// ---- Maintenance windows ----------------------------------------------------

const maxWindow = 14 * 24 * time.Hour

type windowDTO struct {
	ID               string      `json:"id"`
	SiteID           string      `json:"site_id"`
	SiteName         string      `json:"site_name"`
	DeviceIDs        []uuid.UUID `json:"device_ids"`
	StartsAt         time.Time   `json:"starts_at"`
	EndsAt           time.Time   `json:"ends_at"`
	Reason           string      `json:"reason"`
	CreatedBy        string      `json:"created_by"`
	CreatedAt        time.Time   `json:"created_at"`
	EndedEarlyAt     *time.Time  `json:"ended_early_at"`
	Active           bool        `json:"active"`
	SuppressedAlerts int32       `json:"suppressed_alerts"`
}

func windowActive(start, end time.Time, ended *time.Time) bool {
	now := time.Now()
	return ended == nil && !now.Before(start) && now.Before(end)
}

func (a *api) listMaintenanceWindows(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	at, after, ok := timeCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListMaintenanceWindows(r.Context(), store.ListMaintenanceWindowsParams{AllSites: sc.All,
		SiteIds: nonNil(sc.Sites), IncludePast: r.URL.Query().Get("include_past") == "true", AfterAt: at, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[windowDTO]{Items: []windowDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			out.NextCursor = nextTimeCursor(rows[i-1].StartsAt, rows[i-1].ID)
			break
		}
		out.Items = append(out.Items, windowDTO{ID: m.ID.String(), SiteID: m.SiteID.String(), SiteName: m.SiteName, DeviceIDs: m.DeviceIds,
			StartsAt: m.StartsAt, EndsAt: m.EndsAt, Reason: m.Reason, CreatedBy: m.CreatedByName, CreatedAt: m.CreatedAt,
			EndedEarlyAt: m.EndedEarlyAt, Active: windowActive(m.StartsAt, m.EndsAt, m.EndedEarlyAt), SuppressedAlerts: m.SuppressedAlerts})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) createMaintenanceWindow(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SiteID    uuid.UUID   `json:"site_id"`
		DeviceIDs []uuid.UUID `json:"device_ids"`
		StartsAt  time.Time   `json:"starts_at"`
		EndsAt    time.Time   `json:"ends_at"`
		Reason    string      `json:"reason"`
	}
	if !decode(w, r, &body) {
		return
	}
	_, p := authFrom(r.Context())
	if !p.Can(auth.PermMonitoringRead, body.SiteID) {
		notFound(w, r)
		return
	}
	if !p.Can(auth.PermAlertsAck, body.SiteID) {
		a.deny(w, r, auth.PermAlertsAck, &body.SiteID)
		return
	}
	site, err := a.d.Auth.Queries().GetSite(r.Context(), body.SiteID)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	now := time.Now()
	switch {
	case body.StartsAt.IsZero():
		invalid(w, r, "starts_at", "A start time is required.")
		return
	case !body.EndsAt.After(body.StartsAt):
		invalid(w, r, "ends_at", "The end must be after the start.")
		return
	case body.EndsAt.Sub(body.StartsAt) > maxWindow:
		invalid(w, r, "ends_at", "A window lasts at most 14 days.")
		return
	case !body.EndsAt.After(now):
		invalid(w, r, "ends_at", "The end must be in the future.")
		return
	}
	reason, ok := alertReason(w, r, body.Reason)
	if !ok {
		return
	}
	devs := body.DeviceIDs
	if devs != nil {
		slices.SortFunc(devs, func(x, y uuid.UUID) int { return strings.Compare(x.String(), y.String()) })
		devs = slices.Compact(devs)
		if len(devs) < 1 || len(devs) > 500 {
			invalid(w, r, "device_ids", "Name 1 to 500 devices, or omit the field for the whole site.")
			return
		}
		n, err := a.d.Auth.Queries().CountSiteDevices(r.Context(), store.CountSiteDevicesParams{SiteID: body.SiteID, Ids: devs})
		if err != nil {
			a.internal(w, r, err)
			return
		}
		if int(n) != len(devs) {
			invalid(w, r, "device_ids", "Every device must belong to the site.")
			return
		}
	}
	var id uuid.UUID
	err = a.inTx(r, func(q *store.Queries) error {
		var err error
		id, err = q.InsertMaintenanceWindow(r.Context(), store.InsertMaintenanceWindowParams{SiteID: body.SiteID, DeviceIds: devs,
			StartsAt: body.StartsAt, EndsAt: body.EndsAt, Reason: reason, CreatedBy: p.UserID})
		if err != nil {
			return err
		}
		return a.recordAudit(r, q, "maintenance.created", "maintenance_window", id, &body.SiteID, map[string]any{
			"starts_at": body.StartsAt, "ends_at": body.EndsAt, "devices": len(devs)})
	})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, windowDTO{ID: id.String(), SiteID: body.SiteID.String(), SiteName: site.Name, DeviceIDs: devs,
		StartsAt: body.StartsAt, EndsAt: body.EndsAt, Reason: reason, CreatedBy: p.Username, CreatedAt: now,
		Active: windowActive(body.StartsAt, body.EndsAt, nil)})
}

func (a *api) endMaintenanceWindow(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "windowID")
	if !ok {
		return
	}
	m, err := a.d.Auth.Queries().GetMaintenanceWindow(r.Context(), id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		a.internal(w, r, err)
		return
	}
	_, p := authFrom(r.Context())
	if err != nil || !p.Can(auth.PermMonitoringRead, m.SiteID) {
		notFound(w, r)
		return
	}
	if !p.Can(auth.PermAlertsAck, m.SiteID) {
		a.deny(w, r, auth.PermAlertsAck, &m.SiteID)
		return
	}
	ended := false
	err = a.inTx(r, func(q *store.Queries) error {
		n, err := q.EndMaintenanceWindow(r.Context(), store.EndMaintenanceWindowParams{ID: id, Actor: &p.UserID})
		if err != nil || n == 0 {
			return err
		}
		ended = true
		return a.recordAudit(r, q, "maintenance.ended", "maintenance_window", id, &m.SiteID, nil)
	})
	switch {
	case err != nil:
		a.internal(w, r, err)
	case !ended:
		WriteError(w, r, http.StatusConflict, "window_not_active", "The window has already ended.", nil)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
