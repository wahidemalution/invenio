package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/monitoring"
	"invenio/backend/internal/redfish"
	"invenio/backend/internal/store"
)

// Monitoring read models (ADR-0008). Every value comes from a stored
// observation with its own time; freshness is computed here, on read.

// loadMonitoredDevice resolves the device and requires monitoring.read on
// its site; a caller without it gets 404, as for any other site.
func (a *api) loadMonitoredDevice(w http.ResponseWriter, r *http.Request) (store.Device, bool) {
	id, ok := parseID(w, r, "deviceID")
	if !ok {
		return store.Device{}, false
	}
	dev, err := a.d.Auth.Queries().GetDevice(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return dev, false
	}
	if err != nil {
		a.internal(w, r, err)
		return dev, false
	}
	_, p := authFrom(r.Context())
	if !p.Can(auth.PermMonitoringRead, dev.SiteID) {
		notFound(w, r)
		return dev, false
	}
	return dev, true
}

// monitorScope is where the caller may read monitoring data; empty → 403.
func (a *api) monitorScope(w http.ResponseWriter, r *http.Request) (auth.Scope, bool) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermMonitoringRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermMonitoringRead, nil)
		return sc, false
	}
	return sc, true
}

// Time-keyed cursors for newest-first lists.
var cursorStart = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)

func timeCursor(w http.ResponseWriter, r *http.Request) (time.Time, uuid.UUID, bool) {
	key, id, ok := readCursor(w, r)
	if !ok {
		return time.Time{}, id, false
	}
	if key == "" {
		return cursorStart, uuid.Nil, true
	}
	t, err := time.Parse(time.RFC3339Nano, key)
	if err != nil {
		invalid(w, r, "cursor", "The cursor is not valid. Start again from the first page.")
		return t, id, false
	}
	return t, id, true
}

func nextTimeCursor(t time.Time, id uuid.UUID) *string {
	c := encodeCursor(t.UTC().Format(time.RFC3339Nano), id)
	return &c
}

func severityFilter(w http.ResponseWriter, r *http.Request) (*string, bool) {
	v := r.URL.Query().Get("severity")
	switch v {
	case "":
		return nil, true
	case "ok", "warning", "critical", "unknown":
		return &v, true
	}
	invalid(w, r, "severity", "Must be ok, warning, critical or unknown.")
	return nil, false
}

// ---- Device monitoring ------------------------------------------------------

type hostStateDTO struct {
	Power      *string    `json:"power"`
	PowerRaw   *string    `json:"power_raw"`
	Health     *string    `json:"health"`
	HealthRaw  *string    `json:"health_raw"`
	ObservedAt *time.Time `json:"observed_at"`
	Freshness  string     `json:"freshness"`
}

type groupDTO struct {
	Group         string     `json:"group"`
	Freshness     string     `json:"freshness"`
	Completeness  *string    `json:"completeness"`
	ObservedAt    *time.Time `json:"observed_at"`
	LastAttemptAt *time.Time `json:"last_attempt_at"`
	LastSuccessAt *time.Time `json:"last_success_at"`
	ErrorCode     *string    `json:"error_code"`
}

type readingDTO struct {
	Key       string    `json:"key"`
	Scope     string    `json:"scope"`
	Role      *string   `json:"role"`
	Value     *float64  `json:"value"`
	Unit      string    `json:"unit"`
	Quality   string    `json:"quality"`
	SampleAt  time.Time `json:"sample_at"`
	Freshness string    `json:"freshness"`
}

type deviceMonitoringDTO struct {
	DeviceID          string       `json:"device_id"`
	EndpointID        *string      `json:"endpoint_id"`
	MonitoringEnabled bool         `json:"monitoring_enabled"`
	Connectivity      *string      `json:"connectivity"`
	PausedUntil       *time.Time   `json:"paused_until"`
	Host              hostStateDTO `json:"host"`
	Groups            []groupDTO   `json:"groups"`
	Readings          []readingDTO `json:"readings"`
}

// stateData is the stored summary of a state snapshot.
type stateData struct {
	Power     string `json:"power"`
	PowerRaw  string `json:"power_raw"`
	Health    string `json:"health"`
	HealthRaw string `json:"health_raw"`
}

func nonEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func parseState(data []byte) (power, powerRaw, health, healthRaw *string) {
	var d stateData
	if len(data) == 0 || json.Unmarshal(data, &d) != nil {
		return nil, nil, nil, nil
	}
	return nonEmpty(d.Power), nonEmpty(d.PowerRaw), nonEmpty(d.Health), nonEmpty(d.HealthRaw)
}

func (a *api) getDeviceMonitoring(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	now := time.Now().UTC()
	out := deviceMonitoringDTO{DeviceID: dev.ID.String(), Host: hostStateDTO{Freshness: monitoring.NeverObserved},
		Groups: []groupDTO{}, Readings: []readingDTO{}}
	q := a.d.Auth.Queries()
	e, err := q.GetBmcEndpointByDevice(r.Context(), dev.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, out)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	id := e.ID.String()
	out.EndpointID, out.MonitoringEnabled, out.Connectivity = &id, e.MonitoringEnabled, e.Connectivity
	scheds, err := q.EndpointPollSchedules(r.Context(), e.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	for _, s := range scheds {
		if s.PausedUntil != nil && s.PausedUntil.After(now) && (out.PausedUntil == nil || s.PausedUntil.After(*out.PausedUntil)) {
			out.PausedUntil = s.PausedUntil
		}
	}
	snaps, err := q.EndpointSnapshots(r.Context(), e.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	byGroup := map[string]store.BmcSnapshot{}
	for _, s := range snaps {
		byGroup[s.Grp] = s
	}
	for _, g := range redfish.PollGroups {
		d := groupDTO{Group: string(g), Freshness: monitoring.NeverObserved}
		if s, ok := byGroup[string(g)]; ok {
			at := s.LastAttemptAt
			d.Freshness = monitoring.Freshness(s.ObservedAt, string(g), now)
			d.Completeness, d.ObservedAt, d.LastAttemptAt, d.LastSuccessAt, d.ErrorCode = &s.Completeness, s.ObservedAt, &at, s.LastSuccessAt, s.ErrorCode
		}
		out.Groups = append(out.Groups, d)
	}
	if s, ok := byGroup[string(redfish.GroupState)]; ok && s.ObservedAt != nil {
		out.Host.Power, out.Host.PowerRaw, out.Host.Health, out.Host.HealthRaw = parseState(s.Data)
		out.Host.ObservedAt = s.ObservedAt
		out.Host.Freshness = monitoring.Freshness(s.ObservedAt, string(redfish.GroupState), now)
	}
	rows, err := q.LatestReadings(r.Context(), e.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	for _, x := range rows {
		at := x.SampleAt
		out.Readings = append(out.Readings, readingDTO{Key: x.MetricKey, Scope: x.Scope, Role: x.Role, Value: x.Value, Unit: x.Unit,
			Quality: x.Quality, SampleAt: at, Freshness: monitoring.Freshness(&at, string(redfish.GroupTelemetry), now)})
	}
	writeJSON(w, http.StatusOK, out)
}

// syncDeviceMonitoring makes every group due now, at most once per 60 s.
// It never bypasses an authentication pause.
func (a *api) syncDeviceMonitoring(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	if !p.Can(auth.PermMonitoringSync, dev.SiteID) {
		a.deny(w, r, auth.PermMonitoringSync, &dev.SiteID)
		return
	}
	now := time.Now().UTC()
	var code string
	err := a.inTx(r, func(q *store.Queries) error {
		e, err := q.GetBmcEndpointByDevice(r.Context(), dev.ID)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && !e.MonitoringEnabled {
			code = "monitoring_disabled"
			return nil
		}
		if err != nil {
			return err
		}
		n, err := q.RequestPollSync(r.Context(), e.ID)
		if err != nil {
			return err
		}
		if n == 0 {
			code = "sync_rate_limited"
			return nil
		}
		return a.recordAudit(r, q, "monitoring.sync_requested", "bmc_endpoint", e.ID, &e.SiteID, map[string]any{"device_id": dev.ID})
	})
	switch {
	case err != nil:
		a.internal(w, r, err)
	case code == "monitoring_disabled":
		WriteError(w, r, http.StatusConflict, code, "Monitoring is not enabled for this device.", nil)
	case code == "sync_rate_limited":
		w.Header().Set("Retry-After", "60")
		WriteError(w, r, http.StatusTooManyRequests, code, "A refresh was requested less than 60 seconds ago.", nil)
	default:
		writeJSON(w, http.StatusAccepted, map[string]any{"requested_at": now})
	}
}

// ---- Components -------------------------------------------------------------

type componentDTO struct {
	ID               string    `json:"id"`
	Category         string    `json:"category"`
	SlotKey          string    `json:"slot_key"`
	ResourceURI      string    `json:"resource_uri"`
	Serial           *string   `json:"serial"`
	PartNumber       *string   `json:"part_number"`
	Model            *string   `json:"model"`
	CapacityMiB      *int64    `json:"capacity_mib"`
	Health           string    `json:"health"`
	StateRaw         *string   `json:"state_raw"`
	Presence         string    `json:"presence"`
	SuspectedMissing bool      `json:"suspected_missing"`
	MissingCount     int32     `json:"missing_count"`
	FirstSeenAt      time.Time `json:"first_seen_at"`
	LastSeenAt       time.Time `json:"last_seen_at"`
}

type componentGroupDTO struct {
	Category    string         `json:"category"`
	WorstHealth string         `json:"worst_health"`
	Items       []componentDTO `json:"items"`
}

var healthRank = map[string]int{"ok": 0, "unknown": 1, "warning": 2, "critical": 3}

func (a *api) listDeviceComponents(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	rows, err := q.DeviceComponents(r.Context(), dev.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		ObservedAt   *time.Time          `json:"observed_at"`
		Completeness *string             `json:"completeness"`
		Groups       []componentGroupDTO `json:"groups"`
	}{Groups: []componentGroupDTO{}}
	if e, err := q.GetBmcEndpointByDevice(r.Context(), dev.ID); err == nil {
		if s, err := q.GetSnapshot(r.Context(), store.GetSnapshotParams{EndpointID: e.ID, Grp: string(redfish.GroupComponents)}); err == nil {
			out.ObservedAt, out.Completeness = s.ObservedAt, &s.Completeness
		} else if !errors.Is(err, pgx.ErrNoRows) {
			a.internal(w, r, err)
			return
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		a.internal(w, r, err)
		return
	}
	for _, c := range rows {
		n := len(out.Groups)
		if n == 0 || out.Groups[n-1].Category != c.Category {
			out.Groups = append(out.Groups, componentGroupDTO{Category: c.Category, WorstHealth: "ok", Items: []componentDTO{}})
			n++
		}
		g := &out.Groups[n-1]
		if healthRank[c.Health] > healthRank[g.WorstHealth] {
			g.WorstHealth = c.Health
		}
		g.Items = append(g.Items, componentDTO{ID: c.ID.String(), Category: c.Category, SlotKey: c.SlotKey, ResourceURI: c.ResourceUri,
			Serial: c.Serial, PartNumber: c.PartNumber, Model: c.Model, CapacityMiB: c.CapacityMib, Health: c.Health, StateRaw: c.StateRaw,
			Presence: c.Presence, SuspectedMissing: c.SuspectedMissing, MissingCount: c.MissingCount, FirstSeenAt: c.FirstSeenAt, LastSeenAt: c.LastSeenAt})
	}
	writeJSON(w, http.StatusOK, out)
}

type componentChangeDTO struct {
	ID          string          `json:"id"`
	ComponentID string          `json:"component_id"`
	Category    string          `json:"category"`
	SlotKey     string          `json:"slot_key"`
	Kind        string          `json:"kind"`
	Before      json.RawMessage `json:"before"`
	After       json.RawMessage `json:"after"`
	ObservedAt  time.Time       `json:"observed_at"`
}

func (a *api) listComponentChanges(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	at, after, ok := timeCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListComponentChanges(r.Context(), store.ListComponentChangesParams{DeviceID: dev.ID, AfterAt: at, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[componentChangeDTO]{Items: []componentChangeDTO{}}
	for i, c := range rows {
		if int32(i) == limit {
			out.NextCursor = nextTimeCursor(rows[i-1].ObservedAt, rows[i-1].ID)
			break
		}
		out.Items = append(out.Items, componentChangeDTO{ID: c.ID.String(), ComponentID: c.ComponentID.String(), Category: c.Category,
			SlotKey: c.SlotKey, Kind: c.Kind, Before: rawOrNull(c.Before), After: rawOrNull(c.After), ObservedAt: c.ObservedAt})
	}
	writeJSON(w, http.StatusOK, out)
}

// ---- Events and power transitions -------------------------------------------

type hardwareEventDTO struct {
	ID          string     `json:"id"`
	DeviceID    string     `json:"device_id"`
	DeviceName  string     `json:"device_name"`
	SiteID      string     `json:"site_id"`
	EntryID     string     `json:"entry_id"`
	Severity    string     `json:"severity"`
	SeverityRaw *string    `json:"severity_raw"`
	MessageID   *string    `json:"message_id"`
	Message     string     `json:"message"`
	OccurredAt  *time.Time `json:"occurred_at"`
	ReceivedAt  time.Time  `json:"received_at"`
}

func toHardwareEventDTO(e store.ListHardwareEventsRow) hardwareEventDTO {
	return hardwareEventDTO{ID: e.ID.String(), DeviceID: e.DeviceID.String(), DeviceName: e.DeviceName,
		SiteID: e.SiteID.String(), EntryID: e.EntryID, Severity: e.Severity, SeverityRaw: e.SeverityRaw, MessageID: e.MessageID,
		Message: e.Message, OccurredAt: e.OccurredAt, ReceivedAt: e.ReceivedAt}
}

func (a *api) writeEvents(w http.ResponseWriter, r *http.Request, arg store.ListHardwareEventsParams) {
	sev, ok := severityFilter(w, r)
	if !ok {
		return
	}
	at, after, ok := timeCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	arg.Severity, arg.AfterAt, arg.AfterID, arg.PageLimit = sev, at, after, limit+1
	if arg.SiteIds == nil {
		arg.SiteIds = []uuid.UUID{}
	}
	rows, err := a.d.Auth.Queries().ListHardwareEvents(r.Context(), arg)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[hardwareEventDTO]{Items: []hardwareEventDTO{}}
	for i, e := range rows {
		if int32(i) == limit {
			out.NextCursor = nextTimeCursor(rows[i-1].ReceivedAt, rows[i-1].ID)
			break
		}
		out.Items = append(out.Items, toHardwareEventDTO(e))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) listDeviceEvents(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	a.writeEvents(w, r, store.ListHardwareEventsParams{SiteIds: []uuid.UUID{dev.SiteID}, DeviceID: &dev.ID})
}

func (a *api) listMonitoringEvents(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	site, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	if r.URL.Query().Has("page") {
		a.searchEvents(w, r, store.SearchHardwareEventsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site})
		return
	}
	a.writeEvents(w, r, store.ListHardwareEventsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site})
}

// searchEvents answers one numbered page with totals; arg holds the caller's scope.
func (a *api) searchEvents(w http.ResponseWriter, r *http.Request, arg store.SearchHardwareEventsParams) {
	v := r.URL.Query()
	number, ok := pageNumber(w, r)
	if !ok {
		return
	}
	if arg.Severity, ok = severityFilter(w, r); !ok {
		return
	}
	if raw := v.Get("device_id"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			invalid(w, r, "device_id", "Must be a UUID.")
			return
		}
		arg.DeviceID = &id
	}
	switch v.Get("time") {
	case "", "event":
	case "received":
		arg.ByReceived = true
	default:
		invalid(w, r, "time", "Must be event or received.")
		return
	}
	switch arg.Sort = v.Get("sort"); arg.Sort {
	case "":
		arg.Sort = "event_desc"
	case "event_desc", "event_asc", "received_desc", "received_asc":
	default:
		invalid(w, r, "sort", "Must be event_desc, event_asc, received_desc or received_asc.")
		return
	}
	if arg.Since, arg.Until, ok = a.dateRange(w, r); !ok {
		return
	}
	if raw := v.Get("last_hours"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 8784 || arg.Since != nil || arg.Until != nil {
			invalid(w, r, "last_hours", "Must be 1 to 8784, without from and to.")
			return
		}
		until := time.Now()
		since := until.Add(-time.Duration(n) * time.Hour)
		arg.Since, arg.Until = &since, &until
	}
	limit := pageLimit(r)
	arg.Q, arg.PageLimit, arg.Skip = searchTerm(r), limit, (number-1)*limit
	q := a.d.Auth.Queries()
	rows, err := q.SearchHardwareEvents(r.Context(), arg)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	counts, err := q.CountHardwareEvents(r.Context(), store.CountHardwareEventsParams{AllSites: arg.AllSites, SiteIds: arg.SiteIds, SiteID: arg.SiteID,
		DeviceID: arg.DeviceID, Q: arg.Q, ByReceived: arg.ByReceived, Since: arg.Since, Until: arg.Until})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		page[hardwareEventDTO]
		Total  int32            `json:"total"`
		Counts map[string]int32 `json:"counts"`
	}{page[hardwareEventDTO]{Items: []hardwareEventDTO{}}, 0, map[string]int32{"critical": 0, "warning": 0, "ok": 0, "unknown": 0}}
	for _, c := range counts {
		out.Counts[c.Severity] = c.N
		if arg.Severity == nil || *arg.Severity == c.Severity {
			out.Total += c.N
		}
	}
	for _, e := range rows {
		out.Items = append(out.Items, toHardwareEventDTO(store.ListHardwareEventsRow(e)))
	}
	writeJSON(w, http.StatusOK, out)
}

type powerTransitionDTO struct {
	ID             string    `json:"id"`
	FromState      string    `json:"from_state"`
	ToState        string    `json:"to_state"`
	FromObservedAt time.Time `json:"from_observed_at"`
	ToObservedAt   time.Time `json:"to_observed_at"`
}

func (a *api) listPowerTransitions(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	at, after, ok := timeCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListPowerTransitions(r.Context(), store.ListPowerTransitionsParams{DeviceID: dev.ID, AfterAt: at, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[powerTransitionDTO]{Items: []powerTransitionDTO{}}
	for i, t := range rows {
		if int32(i) == limit {
			out.NextCursor = nextTimeCursor(rows[i-1].ToObservedAt, rows[i-1].ID)
			break
		}
		out.Items = append(out.Items, powerTransitionDTO{ID: t.ID.String(), FromState: t.FromState, ToState: t.ToState,
			FromObservedAt: t.FromObservedAt, ToObservedAt: t.ToObservedAt})
	}
	writeJSON(w, http.StatusOK, out)
}

// ---- Fleet health and collector status --------------------------------------

type healthRowDTO struct {
	DeviceID             string     `json:"device_id"`
	DeviceName           string     `json:"device_name"`
	SiteID               string     `json:"site_id"`
	SiteCode             string     `json:"site_code"`
	EndpointID           string     `json:"endpoint_id"`
	Connectivity         *string    `json:"connectivity"`
	Power                *string    `json:"power"`
	Health               *string    `json:"health"`
	WorstComponentHealth *string    `json:"worst_component_health"`
	Freshness            string     `json:"freshness"`
	ObservedAt           *time.Time `json:"observed_at"`
	LastSuccessAt        *time.Time `json:"last_success_at"`
}

func (a *api) listMonitoringHealth(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	site, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListHealthRows(r.Context(), store.ListHealthRowsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites),
		SiteID: site, AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	now := time.Now().UTC()
	out := page[healthRowDTO]{Items: []healthRowDTO{}}
	for i, h := range rows {
		if int32(i) == limit {
			c := encodeCursor(strings.ToLower(rows[i-1].DeviceName), rows[i-1].EndpointID)
			out.NextCursor = &c
			break
		}
		d := healthRowDTO{DeviceID: h.DeviceID.String(), DeviceName: h.DeviceName, SiteID: h.SiteID.String(), SiteCode: h.SiteCode,
			EndpointID: h.EndpointID.String(), Connectivity: h.Connectivity, WorstComponentHealth: nonEmpty(h.WorstComponentHealth),
			Freshness: monitoring.Freshness(h.ObservedAt, string(redfish.GroupState), now), ObservedAt: h.ObservedAt, LastSuccessAt: h.LastSuccessAt}
		if h.ObservedAt != nil {
			d.Power, _, d.Health, _ = parseState(h.StateData)
		}
		out.Items = append(out.Items, d)
	}
	writeJSON(w, http.StatusOK, out)
}

type heartbeatDTO struct {
	Owner      string    `json:"owner"`
	Role       string    `json:"role"`
	StartedAt  time.Time `json:"started_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	Alive      bool      `json:"alive"`
}

func (a *api) getCollectorStatus(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.monitorScope(w, r); !ok {
		return
	}
	q := a.d.Auth.Queries()
	beats, err := q.ListHeartbeats(r.Context())
	if err != nil {
		a.internal(w, r, err)
		return
	}
	lag, err := q.PollLag(r.Context())
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Heartbeats []heartbeatDTO `json:"heartbeats"`
		LagSeconds float64        `json:"lag_seconds"`
		Overdue    int32          `json:"overdue"`
	}{heartbeats(beats, time.Now()), lag.LagSeconds, lag.Overdue})
}

func heartbeats(beats []store.CollectorHeartbeat, now time.Time) []heartbeatDTO {
	out := []heartbeatDTO{}
	for _, b := range beats {
		out = append(out, heartbeatDTO{Owner: b.Owner, Role: b.Role, StartedAt: b.StartedAt, LastSeenAt: b.LastSeenAt,
			Alive: now.Sub(b.LastSeenAt) <= 45*time.Second})
	}
	return out
}
