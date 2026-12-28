package httpapi

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

type manufacturerDTO struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (a *api) listManufacturers(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	if !p.CanAnywhere(auth.PermInventoryRead) {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	rows, err := a.d.Auth.Queries().ListManufacturers(r.Context())
	if err != nil {
		a.internal(w, r, err)
		return
	}
	items := make([]manufacturerDTO, 0, len(rows))
	for _, m := range rows {
		items = append(items, manufacturerDTO{ID: m.ID.String(), Name: m.Name})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type templateDTO struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	SpeedMbps *int32 `json:"speed_mbps"`
}

type deviceTypeDTO struct {
	ID               string        `json:"id"`
	ManufacturerID   string        `json:"manufacturer_id"`
	ManufacturerName string        `json:"manufacturer_name"`
	Model            string        `json:"model"`
	Category         string        `json:"category"`
	HeightU          int32         `json:"height_u"`
	Depth            string        `json:"depth"`
	Notes            *string       `json:"notes"`
	RowVersion       int32         `json:"row_version"`
	DeviceCount      int32         `json:"device_count"`
	TemplateCount    int32         `json:"template_count"`
	Templates        []templateDTO `json:"interface_templates"`
	CreatedAt        time.Time     `json:"-"`
}

func toTypeDTO(m store.GetDeviceTypeSummaryRow, tpl []store.DeviceTypeInterfaceTemplate) deviceTypeDTO {
	out := deviceTypeDTO{ID: m.ID.String(), ManufacturerID: m.ManufacturerID.String(), ManufacturerName: m.ManufacturerName,
		Model: m.Model, Category: m.Category, HeightU: m.HeightU, Depth: m.Depth, Notes: m.Notes, RowVersion: m.RowVersion,
		DeviceCount: m.DeviceCount, TemplateCount: m.TemplateCount, Templates: []templateDTO{}}
	for _, t := range tpl {
		out.Templates = append(out.Templates, templateDTO{Name: t.Name, Kind: t.Kind, SpeedMbps: t.SpeedMbps})
	}
	return out
}

func (a *api) listDeviceTypes(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	if !p.CanAnywhere(auth.PermInventoryRead) {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListDeviceTypes(r.Context(), store.ListDeviceTypesParams{AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[deviceTypeDTO]{Items: []deviceTypeDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toTypeDTO(store.GetDeviceTypeSummaryRow{ID: m.ID, ManufacturerID: m.ManufacturerID, Model: m.Model,
			Category: m.Category, HeightU: m.HeightU, Depth: m.Depth, Notes: m.Notes, RowVersion: m.RowVersion,
			ManufacturerName: m.ManufacturerName, DeviceCount: m.DeviceCount, TemplateCount: m.TemplateCount}, nil))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) typeDetail(r *http.Request, q *store.Queries, id uuid.UUID) (deviceTypeDTO, error) {
	sum, err := q.GetDeviceTypeSummary(r.Context(), id)
	if err != nil {
		return deviceTypeDTO{}, err
	}
	tpl, err := q.ListInterfaceTemplates(r.Context(), id)
	if err != nil {
		return deviceTypeDTO{}, err
	}
	return toTypeDTO(sum, tpl), nil
}

func (a *api) getDeviceType(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	if !p.CanAnywhere(auth.PermInventoryRead) {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	id, ok := parseID(w, r, "typeID")
	if !ok {
		return
	}
	dto, err := a.typeDetail(r, a.d.Auth.Queries(), id)
	if err == pgx.ErrNoRows {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

var (
	categories = map[string]bool{"server": true, "switch": true, "pdu": true, "storage": true, "other": true}
	ifaceKinds = map[string]bool{"rj45": true, "sfp": true, "sfp_plus": true, "sfp28": true, "qsfp_plus": true, "qsfp28": true, "bmc": true, "console": true, "other": true}
)

func templateFieldError(tpl []templateDTO) *fieldError {
	if len(tpl) > 256 {
		return &fieldError{"interface_templates", "At most 256 interface templates."}
	}
	seen := map[string]bool{}
	for i := range tpl {
		t := &tpl[i]
		t.Name = strings.TrimSpace(t.Name)
		switch {
		case utf8.RuneCountInString(t.Name) < 1 || utf8.RuneCountInString(t.Name) > 64:
			return &fieldError{"interface_templates", "Each interface name must be 1 to 64 characters."}
		case !ifaceKinds[t.Kind]:
			return &fieldError{"interface_templates", "Unknown interface kind."}
		case t.SpeedMbps != nil && *t.SpeedMbps < 1:
			return &fieldError{"interface_templates", "Interface speed must be positive."}
		case seen[strings.ToLower(t.Name)]:
			return &fieldError{"interface_templates", "Interface names must be unique within a type."}
		}
		seen[strings.ToLower(t.Name)] = true
	}
	return nil
}

type createDeviceTypeRequest struct {
	Manufacturer string        `json:"manufacturer"`
	Model        string        `json:"model"`
	Category     string        `json:"category"`
	HeightU      int32         `json:"height_u"`
	Depth        string        `json:"depth"`
	Notes        *string       `json:"notes"`
	Templates    []templateDTO `json:"interface_templates"`
}

func typeFieldError(model, category string, height int32, depth string, notes *string) *fieldError {
	switch {
	case utf8.RuneCountInString(model) < 1 || utf8.RuneCountInString(model) > 200:
		return &fieldError{"model", "Model must be 1 to 200 characters."}
	case !categories[category]:
		return &fieldError{"category", "Category must be server, switch, pdu, storage or other."}
	case height < 0 || height > 100:
		return &fieldError{"height_u", "Height must be between 0 and 100 U."}
	case depth != "full" && depth != "half":
		return &fieldError{"depth", "Depth must be full or half."}
	case notes != nil && utf8.RuneCountInString(*notes) > 1000:
		return &fieldError{"notes", "Notes must be at most 1000 characters."}
	}
	return nil
}

func (a *api) createDeviceType(w http.ResponseWriter, r *http.Request) {
	var req createDeviceTypeRequest
	if !decode(w, r, &req) {
		return
	}
	req.Manufacturer, req.Model = strings.TrimSpace(req.Manufacturer), strings.TrimSpace(req.Model)
	req.Notes = trimmedOrNil(req.Notes)
	if req.Depth == "" {
		req.Depth = "full"
	}
	if n := utf8.RuneCountInString(req.Manufacturer); n < 1 || n > 100 {
		invalid(w, r, "manufacturer", "Manufacturer must be 1 to 100 characters.")
		return
	}
	if fe := typeFieldError(req.Model, req.Category, req.HeightU, req.Depth, req.Notes); fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	if fe := templateFieldError(req.Templates); fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	var out deviceTypeDTO
	err := a.inTx(r, func(q *store.Queries) error {
		m, err := q.UpsertManufacturer(r.Context(), req.Manufacturer)
		if err != nil {
			return err
		}
		t, err := q.CreateDeviceType(r.Context(), store.CreateDeviceTypeParams{ManufacturerID: m.ID, Model: req.Model, Category: req.Category,
			HeightU: req.HeightU, Depth: req.Depth, Notes: req.Notes})
		if err != nil {
			return err
		}
		for _, tp := range req.Templates {
			if _, err := q.CreateInterfaceTemplate(r.Context(), store.CreateInterfaceTemplateParams{DeviceTypeID: t.ID, Name: tp.Name, Kind: tp.Kind, SpeedMbps: tp.SpeedMbps}); err != nil {
				return err
			}
		}
		if out, err = a.typeDetail(r, q, t.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "device_types.create", "device_type", t.ID, nil,
			map[string]any{"manufacturer": m.Name, "model": t.Model, "height_u": t.HeightU, "templates": len(req.Templates)})
	})
	if conflictOn(w, r, err, "device_types_model_unique", "device_type_taken", "This manufacturer already has a device type with this model.", nil) {
		return
	}
	a.finish(w, r, err, http.StatusCreated, func() any { return out })
}

type updateDeviceTypeRequest struct {
	RowVersion int32            `json:"row_version"`
	Model      *string          `json:"model"`
	Category   *string          `json:"category"`
	HeightU    *int32           `json:"height_u"`
	Depth      *string          `json:"depth"`
	Notes      optional[string] `json:"notes"`
	Templates  *[]templateDTO   `json:"interface_templates"`
}

func (a *api) updateDeviceType(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "typeID")
	if !ok {
		return
	}
	var req updateDeviceTypeRequest
	if !decode(w, r, &req) {
		return
	}
	var out deviceTypeDTO
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.LockDeviceType(r.Context(), id)
		if err != nil {
			return err
		}
		sum, err := q.GetDeviceTypeSummary(r.Context(), id)
		if err != nil {
			return err
		}
		model, category, height, depth := cur.Model, cur.Category, cur.HeightU, cur.Depth
		if req.Model != nil {
			model = strings.TrimSpace(*req.Model)
		}
		if req.Category != nil {
			category = *req.Category
		}
		if req.HeightU != nil {
			height = *req.HeightU
		}
		if req.Depth != nil {
			depth = *req.Depth
		}
		notes := trimmedOrNil(req.Notes.or(cur.Notes))
		if fe := typeFieldError(model, category, height, depth, notes); fe != nil {
			return fe
		}
		if req.Templates != nil {
			if fe := templateFieldError(*req.Templates); fe != nil {
				return fe
			}
		}
		if sum.DeviceCount > 0 && (height != cur.HeightU || depth != cur.Depth) {
			return errTypeInUse
		}
		if _, err := q.UpdateDeviceType(r.Context(), store.UpdateDeviceTypeParams{ID: id, Model: model, Category: category,
			HeightU: height, Depth: depth, Notes: notes, RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		if req.Templates != nil {
			if err := q.DeleteInterfaceTemplates(r.Context(), id); err != nil {
				return err
			}
			for _, tp := range *req.Templates {
				if _, err := q.CreateInterfaceTemplate(r.Context(), store.CreateInterfaceTemplateParams{DeviceTypeID: id, Name: tp.Name, Kind: tp.Kind, SpeedMbps: tp.SpeedMbps}); err != nil {
					return err
				}
			}
		}
		if out, err = a.typeDetail(r, q, id); err != nil {
			return err
		}
		return a.recordAudit(r, q, "device_types.update", "device_type", id, nil, map[string]any{"model": model, "height_u": height})
	})
	if err == errTypeInUse {
		WriteError(w, r, http.StatusConflict, "device_type_in_use", "Height and depth cannot change while devices use this type.", nil)
		return
	}
	if conflictOn(w, r, err, "device_types_model_unique", "device_type_taken", "This manufacturer already has a device type with this model.", nil) {
		return
	}
	a.finish(w, r, err, http.StatusOK, func() any { return out })
}

type typeInUseError struct{}

func (typeInUseError) Error() string { return "device type in use" }

var errTypeInUse error = typeInUseError{}

func trimmedOrNil(p *string) *string {
	if p == nil {
		return nil
	}
	s := strings.TrimSpace(*p)
	if s == "" {
		return nil
	}
	return &s
}
