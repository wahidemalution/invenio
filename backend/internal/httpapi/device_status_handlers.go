package httpapi

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/inventory"
	"invenio/backend/internal/store"
)

// Device status, hostname, site change and history (ADR-0017).

func conflict(code, msg string, details map[string]any) error {
	return &inventory.Error{Kind: inventory.KindConflict, Code: code, Message: msg, Details: details}
}

var errDeviceArchived = conflict("device_archived", "An archived device cannot be edited.", nil)

// lockDevice locks the device row and checks the version the client saw.
func lockDevice(r *http.Request, q *store.Queries, id uuid.UUID, version int32) (store.Device, error) {
	dev, err := q.LockDevice(r.Context(), id)
	if err != nil {
		return dev, err
	}
	if dev.RowVersion != version {
		return dev, errStaleRow
	}
	if dev.ArchivedAt != nil {
		return dev, errDeviceArchived
	}
	return dev, nil
}

// optionalReason trims a reason that may be left empty.
func optionalReason(w http.ResponseWriter, r *http.Request, reason string) (string, bool) {
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > 500 {
		invalid(w, r, "reason", "Reason must be at most 500 characters.")
		return "", false
	}
	return reason, true
}

type setHostnameRequest struct {
	RowVersion int32   `json:"row_version"`
	Hostname   *string `json:"hostname"`
	Reason     string  `json:"reason"`
}

func (a *api) setDeviceHostname(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req setHostnameRequest
	if !decode(w, r, &req) {
		return
	}
	hostname, issue := inventory.NormalizeHostname(req.Hostname)
	if issue != nil {
		issueResponse(w, r, []inventory.FieldIssue{*issue})
		return
	}
	reason, ok := optionalReason(w, r, req.Reason)
	if !ok {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		dev, err := lockDevice(r, q, cur.ID, req.RowVersion)
		if err != nil {
			return err
		}
		ties, err := q.DeviceSiteBlockers(r.Context(), dev.ID)
		if err != nil {
			return err
		}
		installed := ties.Placements > 0
		// 0U devices never occupy units, so they cannot wait for a rack.
		if hostname != nil && !installed && cur.TypeHeightU > 0 {
			return conflict("device_not_installed", "Install the device in a rack before assigning a hostname.", nil)
		}
		after, err := inventory.ApplyStatusTx(r.Context(), q, dev, hostname, installed, actorOf(r), "hostname", reason)
		if err != nil {
			return err
		}
		if sameHostname(dev.Hostname, after.Hostname) {
			return nil
		}
		return a.recordAudit(r, q, "devices.hostname", "device", dev.ID, &dev.SiteID,
			map[string]any{"from": dev.Hostname, "to": after.Hostname, "status": after.Lifecycle, "reason": reason})
	})
	if conflictOn(w, r, err, "devices_hostname_unique", "hostname_taken", "Another device already uses this hostname.", nil) {
		return
	}
	if err != nil {
		a.finish(w, r, err, http.StatusOK, nil)
		return
	}
	a.respondDevice(w, r, cur.ID, http.StatusOK)
}

func sameHostname(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

type setStatusRequest struct {
	RowVersion int32  `json:"row_version"`
	Offline    bool   `json:"offline"`
	Reason     string `json:"reason"`
}

func (a *api) setDeviceStatus(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req setStatusRequest
	if !decode(w, r, &req) {
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		dev, err := lockDevice(r, q, cur.ID, req.RowVersion)
		if err != nil {
			return err
		}
		if req.Offline == (dev.Lifecycle == inventory.StatusOffline) {
			return nil
		}
		ties, err := q.DeviceSiteBlockers(r.Context(), dev.ID)
		if err != nil {
			return err
		}
		after, err := inventory.SetOfflineTx(r.Context(), q, dev, req.Offline, ties.Placements > 0, actorOf(r), reason)
		if err != nil {
			return err
		}
		return a.recordAudit(r, q, "devices.status", "device", dev.ID, &dev.SiteID,
			map[string]any{"from": dev.Lifecycle, "to": after.Lifecycle, "reason": reason})
	})
	if err != nil {
		a.finish(w, r, err, http.StatusOK, nil)
		return
	}
	a.respondDevice(w, r, cur.ID, http.StatusOK)
}

type changeSiteRequest struct {
	RowVersion int32  `json:"row_version"`
	SiteID     string `json:"site_id"`
	Reason     string `json:"reason"`
}

func (a *api) changeDeviceSite(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req changeSiteRequest
	if !decode(w, r, &req) {
		return
	}
	dest, err := uuid.Parse(req.SiteID)
	if err != nil {
		invalid(w, r, "site_id", "Choose a site.")
		return
	}
	if dest == cur.SiteID {
		invalid(w, r, "site_id", "The device is already in this site.")
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok || !a.canWrite(w, r, dest) {
		return
	}
	err = a.inTx(r, func(q *store.Queries) error {
		dev, err := lockDevice(r, q, cur.ID, req.RowVersion)
		if err != nil {
			return err
		}
		to, err := q.GetSite(r.Context(), dest)
		if err != nil {
			return err
		}
		ties, err := q.DeviceSiteBlockers(r.Context(), dev.ID)
		if err != nil {
			return err
		}
		if blockers := siteBlockers(ties); len(blockers) > 0 {
			return conflict("device_site_locked", "The device is still tied to its site. Release these first: "+strings.Join(blockers, ", ")+".",
				map[string]any{"blockers": blockers})
		}
		if _, err := q.SetDeviceSite(r.Context(), store.SetDeviceSiteParams{ID: dev.ID, SiteID: dest, RowVersion: dev.RowVersion}); err != nil {
			return err
		}
		from, toCode := cur.SiteCode, to.Code
		var why *string
		if reason != "" {
			why = &reason
		}
		actor := actorOf(r)
		if err := q.InsertDeviceHistory(r.Context(), store.InsertDeviceHistoryParams{DeviceID: dev.ID, ActorID: &actor, Field: "site",
			FromValue: &from, ToValue: &toCode, Cause: "site", Reason: why}); err != nil {
			return err
		}
		return a.recordAudit(r, q, "devices.site", "device", dev.ID, &dest,
			map[string]any{"from_site_id": dev.SiteID.String(), "to_site_id": dest.String(), "reason": reason})
	})
	if deviceUniqueConflict(w, r, err, nil) {
		return
	}
	if err != nil {
		a.finish(w, r, err, http.StatusOK, nil)
		return
	}
	a.respondDevice(w, r, cur.ID, http.StatusOK)
}

// siteBlockers names, in the user's words, what keeps a device in its site.
func siteBlockers(t store.DeviceSiteBlockersRow) []string {
	var out []string
	if t.Placements > 0 {
		out = append(out, "rack placement")
	}
	if t.BmcEndpoints > 0 {
		out = append(out, "BMC registration")
	}
	if t.Cables > 0 {
		out = append(out, "connected cables")
	}
	if t.Addresses > 0 {
		out = append(out, "IP addresses")
	}
	if t.SiteVlans > 0 {
		out = append(out, "site VLANs on its interfaces")
	}
	return out
}

func actorOf(r *http.Request) uuid.UUID {
	_, p := authFrom(r.Context())
	return p.UserID
}

type deviceHistoryDTO struct {
	ID         int64     `json:"id"`
	OccurredAt time.Time `json:"occurred_at"`
	Field      string    `json:"field"`
	FromValue  *string   `json:"from_value"`
	ToValue    *string   `json:"to_value"`
	Cause      string    `json:"cause"`
	Reason     *string   `json:"reason"`
	ActorName  *string   `json:"actor_name"`
}

func (a *api) deviceHistory(w http.ResponseWriter, r *http.Request) {
	d, ok := a.loadDevice(w, r)
	if !ok {
		return
	}
	before, ok := numericCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListDeviceHistory(r.Context(), store.ListDeviceHistoryParams{DeviceID: d.ID, BeforeID: before, PageLimit: limit + 1})
	if err != nil && err != pgx.ErrNoRows {
		a.internal(w, r, err)
		return
	}
	out := page[deviceHistoryDTO]{Items: []deviceHistoryDTO{}}
	for i, h := range rows {
		if int32(i) == limit {
			c := itoa64(rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, deviceHistoryDTO{ID: h.ID, OccurredAt: h.OccurredAt, Field: h.Field, FromValue: h.FromValue,
			ToValue: h.ToValue, Cause: h.Cause, Reason: h.Reason, ActorName: h.ActorUsername})
	}
	writeJSON(w, http.StatusOK, out)
}
