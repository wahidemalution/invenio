package httpapi

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	"invenio/backend/internal/inventory"
	"invenio/backend/internal/store"
)

const maxDevicesAtOnce = 64

type createDevicesRequest struct {
	SiteID         string  `json:"site_id"`
	TypeID         string  `json:"type_id"`
	OwnerLabel     *string `json:"owner_label"`
	Notes          *string `json:"notes"`
	SerialVerified bool    `json:"serial_verified"`
	Items          []struct {
		Name         string  `json:"name"`
		SerialNumber *string `json:"serial_number"`
		AssetTag     *string `json:"asset_tag"`
	} `json:"items"`
}

// createDevices creates several devices of one type in one site: all or none
// (ADR-0027). What is wrong with a row is answered with its number.
func (a *api) createDevices(w http.ResponseWriter, r *http.Request) {
	var req createDevicesRequest
	if !decode(w, r, &req) {
		return
	}
	siteID, err := uuid.Parse(req.SiteID)
	if err != nil {
		invalid(w, r, "site_id", "Choose a site.")
		return
	}
	typeID, err := uuid.Parse(req.TypeID)
	if err != nil {
		invalid(w, r, "type_id", "Choose a device type.")
		return
	}
	if !a.canWrite(w, r, siteID) {
		return
	}
	if len(req.Items) < 1 || len(req.Items) > maxDevicesAtOnce {
		invalid(w, r, "items", "Create 1 to 64 devices at a time.")
		return
	}
	fields := make([]inventory.DeviceFields, len(req.Items))
	seen := map[string]bool{}
	for i, it := range req.Items {
		f := inventory.DeviceFields{Name: it.Name, AssetTag: it.AssetTag, SerialNumber: it.SerialNumber, Lifecycle: inventory.StatusPlanned,
			SerialVerified: req.SerialVerified && trimmedOrNil(it.SerialNumber) != nil, OwnerLabel: req.OwnerLabel, Notes: req.Notes}
		if issues := f.Normalize(); len(issues) > 0 {
			WriteError(w, r, http.StatusUnprocessableEntity, issues[0].Code, issues[0].Message, map[string]any{"field": issues[0].Field, "row": i + 1})
			return
		}
		if f.SerialNumber != nil {
			k := strings.ToLower(*f.SerialNumber)
			if seen[k] {
				WriteError(w, r, http.StatusUnprocessableEntity, "validation_failed", "Serial number "+*f.SerialNumber+" is entered twice.",
					map[string]any{"field": "serial_number", "row": i + 1})
				return
			}
			seen[k] = true
		}
		fields[i] = f
	}
	out := struct {
		Items []deviceDTO `json:"items"`
	}{}
	row := 0
	err = a.inTx(r, func(q *store.Queries) error {
		if _, err := q.GetSite(r.Context(), siteID); err != nil {
			return err
		}
		typ, err := q.GetDeviceType(r.Context(), typeID)
		if err != nil {
			return err
		}
		for i, f := range fields {
			row = i + 1
			d, err := a.insertDevice(r, q, f, siteID, typ)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, toDeviceDTO(d))
		}
		return nil
	})
	if deviceUniqueConflict(w, r, err, map[string]any{"row": row}) {
		return
	}
	a.finish(w, r, err, http.StatusCreated, func() any { return out })
}
