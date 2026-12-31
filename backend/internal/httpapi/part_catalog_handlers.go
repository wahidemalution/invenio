package httpapi

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

// Part types and vendors (ADR-0027). Like device types they belong to no site:
// every inventory reader sees them, global inventory.write changes them.

// partSpec is what describes a type, apart from its kind and manufacturer.
type partSpec struct {
	Model      string  `json:"model"`
	PartNumber *string `json:"part_number"`
	CapacityGB *int32  `json:"capacity_gb"`
	Media      *string `json:"media"`
	SpeedMTs   *int32  `json:"speed_mts"`
	PowerW     *int32  `json:"power_w"`
	Notes      *string `json:"notes"`
}

type partTypeDTO struct {
	ID             string `json:"id"`
	Kind           string `json:"kind"`
	ManufacturerID string `json:"manufacturer_id"`
	Manufacturer   string `json:"manufacturer"`
	partSpec
	RowVersion int32 `json:"row_version"`
	PartCount  int32 `json:"part_count"`
}

func toPartTypeDTO(t store.PartType, manufacturer string, count int32) partTypeDTO {
	return partTypeDTO{ID: t.ID.String(), Kind: t.Kind, ManufacturerID: t.ManufacturerID.String(), Manufacturer: manufacturer,
		partSpec: partSpec{Model: t.Model, PartNumber: t.PartNumber, CapacityGB: t.CapacityGb, Media: t.Media, SpeedMTs: t.SpeedMts,
			PowerW: t.PowerW, Notes: t.Notes}, RowVersion: t.RowVersion, PartCount: count}
}

// clean trims the values and checks them for the kind of part.
func (s *partSpec) clean(kind string) error {
	s.Model = strings.TrimSpace(s.Model)
	if n := utf8.RuneCountInString(s.Model); n < 1 || n > 200 {
		return &fieldError{"model", "Model must be 1 to 200 characters."}
	}
	var err error
	if s.PartNumber, err = partText("part_number", "Part number", s.PartNumber, 128); err != nil {
		return err
	}
	if s.Notes, err = partText("notes", "Notes", s.Notes, 1000); err != nil {
		return err
	}
	for _, x := range []struct {
		field string
		v     *int32
		limit int32
		kinds []string
	}{
		{"capacity_gb", s.CapacityGB, 1_000_000, []string{"disk", "memory", "gpu"}},
		{"speed_mts", s.SpeedMTs, 100_000, []string{"memory"}},
		{"power_w", s.PowerW, 100_000, []string{"psu"}},
	} {
		if x.v == nil {
			continue
		}
		if !slices.Contains(x.kinds, kind) {
			return &fieldError{x.field, "This value does not belong to this kind of part."}
		}
		if *x.v < 1 || *x.v > x.limit {
			return &fieldError{x.field, "Enter a whole number from 1 to " + strconv.Itoa(int(x.limit)) + "."}
		}
	}
	s.Media = trimmedOrNil(s.Media)
	if s.Media != nil && (kind != "disk" || !slices.Contains([]string{"ssd", "hdd", "nvme"}, *s.Media)) {
		return &fieldError{"media", "Disk type must be ssd, hdd or nvme, and only a disk has one."}
	}
	return nil
}

func (a *api) listPartTypes(w http.ResponseWriter, r *http.Request) {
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
	rows, err := a.d.Auth.Queries().ListPartTypes(r.Context(), store.ListPartTypesParams{AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[partTypeDTO]{Items: []partTypeDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].PartType.ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toPartTypeDTO(m.PartType, m.ManufacturerName, m.PartCount))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) finishPartType(w http.ResponseWriter, r *http.Request, err error, status int, out *partTypeDTO) {
	if conflictOn(w, r, err, "part_types_model_unique", "part_type_taken", "This part type is already in the list.", nil) {
		return
	}
	a.finish(w, r, err, status, func() any { return *out })
}

func (a *api) createPartType(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind         string `json:"kind"`
		Manufacturer string `json:"manufacturer"`
		partSpec
	}
	if !decode(w, r, &req) {
		return
	}
	if !slices.Contains(partKinds, req.Kind) {
		invalid(w, r, "kind", "Unknown kind of part.")
		return
	}
	req.Manufacturer = strings.TrimSpace(req.Manufacturer)
	if n := utf8.RuneCountInString(req.Manufacturer); n < 1 || n > 100 {
		invalid(w, r, "manufacturer", "Manufacturer must be 1 to 100 characters.")
		return
	}
	if err := req.partSpec.clean(req.Kind); err != nil {
		a.finish(w, r, err, 0, nil)
		return
	}
	var out partTypeDTO
	err := a.inTx(r, func(q *store.Queries) error {
		m, err := q.UpsertManufacturer(r.Context(), req.Manufacturer)
		if err != nil {
			return err
		}
		t, err := q.CreatePartType(r.Context(), store.CreatePartTypeParams{Kind: req.Kind, ManufacturerID: m.ID, Model: req.Model, PartNumber: req.PartNumber,
			CapacityGb: req.CapacityGB, Media: req.Media, SpeedMts: req.SpeedMTs, PowerW: req.PowerW, Notes: req.Notes})
		if err != nil {
			return err
		}
		out = toPartTypeDTO(t, m.Name, 0)
		return a.recordAudit(r, q, "part_types.create", "part_type", t.ID, nil, map[string]any{"kind": t.Kind, "manufacturer": m.Name, "model": t.Model})
	})
	a.finishPartType(w, r, err, http.StatusCreated, &out)
}

func (a *api) updatePartType(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "partTypeID")
	if !ok {
		return
	}
	var req struct {
		RowVersion int32            `json:"row_version"`
		Model      *string          `json:"model"`
		PartNumber optional[string] `json:"part_number"`
		CapacityGB optional[int32]  `json:"capacity_gb"`
		Media      optional[string] `json:"media"`
		SpeedMTs   optional[int32]  `json:"speed_mts"`
		PowerW     optional[int32]  `json:"power_w"`
		Notes      optional[string] `json:"notes"`
	}
	if !decode(w, r, &req) {
		return
	}
	var out partTypeDTO
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.GetPartType(r.Context(), id)
		if err != nil {
			return err
		}
		t := cur.PartType
		s := partSpec{Model: t.Model, PartNumber: req.PartNumber.or(t.PartNumber), CapacityGB: req.CapacityGB.or(t.CapacityGb), Media: req.Media.or(t.Media),
			SpeedMTs: req.SpeedMTs.or(t.SpeedMts), PowerW: req.PowerW.or(t.PowerW), Notes: req.Notes.or(t.Notes)}
		if req.Model != nil {
			s.Model = *req.Model
		}
		if err := s.clean(t.Kind); err != nil {
			return err
		}
		after, err := q.UpdatePartType(r.Context(), store.UpdatePartTypeParams{ID: id, Model: s.Model, PartNumber: s.PartNumber, CapacityGb: s.CapacityGB,
			Media: s.Media, SpeedMts: s.SpeedMTs, PowerW: s.PowerW, Notes: s.Notes, ExpectedVersion: req.RowVersion})
		if err == pgx.ErrNoRows {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		out = toPartTypeDTO(after, cur.ManufacturerName, cur.PartCount)
		return a.recordAudit(r, q, "part_types.update", "part_type", id, nil, map[string]any{"kind": t.Kind, "model_from": t.Model, "model_to": after.Model})
	})
	a.finishPartType(w, r, err, http.StatusOK, &out)
}

func (a *api) deletePartType(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "partTypeID")
	if !ok {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.GetPartType(r.Context(), id)
		if err != nil {
			return err
		}
		if _, err := q.DeletePartType(r.Context(), id); err != nil {
			return err
		}
		return a.recordAudit(r, q, "part_types.delete", "part_type", id, nil,
			map[string]any{"kind": cur.PartType.Kind, "manufacturer": cur.ManufacturerName, "model": cur.PartType.Model})
	})
	a.finishCatalogDelete(w, r, err, "parts_type_fk", "part_type_in_use", "Parts of this type are recorded, so it cannot be deleted.")
}

// finishCatalogDelete answers 409 when the parts still point to the deleted row.
func (a *api) finishCatalogDelete(w http.ResponseWriter, r *http.Request, err error, constraint, code, msg string) {
	if foreignKeyOn(err, constraint) {
		WriteError(w, r, http.StatusConflict, code, msg, nil)
		return
	}
	if err != nil {
		a.finish(w, r, err, 0, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// foreignKeyOn tells whether err is a violation of the named foreign key.
// ON DELETE RESTRICT has a code of its own.
func foreignKeyOn(err error, constraint string) bool {
	code, name := pgViolation(err)
	return (code == "23503" || code == "23001") && name == constraint
}

// ---- Vendors ---------------------------------------------------------------

type vendorFields struct {
	Name        string  `json:"name"`
	ContactName *string `json:"contact_name"`
	Phone       *string `json:"phone"`
	Email       *string `json:"email"`
	Notes       *string `json:"notes"`
}

type vendorDTO struct {
	ID string `json:"id"`
	vendorFields
	RowVersion int32 `json:"row_version"`
	PartCount  int32 `json:"part_count"`
}

func toVendorDTO(v store.Vendor, count int32) vendorDTO {
	return vendorDTO{ID: v.ID.String(), vendorFields: vendorFields{Name: v.Name, ContactName: v.ContactName, Phone: v.Phone, Email: v.Email, Notes: v.Notes},
		RowVersion: v.RowVersion, PartCount: count}
}

func (f *vendorFields) clean() error {
	f.Name = strings.TrimSpace(f.Name)
	if n := utf8.RuneCountInString(f.Name); n < 1 || n > 200 {
		return &fieldError{"name", "Name must be 1 to 200 characters."}
	}
	for _, x := range []struct {
		field, label string
		v            **string
		limit        int
	}{
		{"contact_name", "Contact", &f.ContactName, 200},
		{"phone", "Phone", &f.Phone, 50},
		{"email", "Email", &f.Email, 254},
		{"notes", "Notes", &f.Notes, 1000},
	} {
		v, err := partText(x.field, x.label, *x.v, x.limit)
		if err != nil {
			return err
		}
		*x.v = v
	}
	if f.Email != nil {
		if at := strings.LastIndex(*f.Email, "@"); at < 1 || at == len(*f.Email)-1 || strings.ContainsAny(*f.Email, " \t\r\n") {
			return &fieldError{"email", "Enter an email address, such as name@example.net."}
		}
	}
	return nil
}

func (a *api) listVendors(w http.ResponseWriter, r *http.Request) {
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
	rows, err := a.d.Auth.Queries().ListVendors(r.Context(), store.ListVendorsParams{AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[vendorDTO]{Items: []vendorDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].Vendor.ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toVendorDTO(m.Vendor, m.PartCount))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) finishVendor(w http.ResponseWriter, r *http.Request, err error, status int, out *vendorDTO) {
	if conflictOn(w, r, err, "vendors_name_unique", "vendor_taken", "A vendor with this name is already in the list.", nil) {
		return
	}
	a.finish(w, r, err, status, func() any { return *out })
}

func (a *api) createVendor(w http.ResponseWriter, r *http.Request) {
	var req vendorFields
	if !decode(w, r, &req) {
		return
	}
	if err := req.clean(); err != nil {
		a.finish(w, r, err, 0, nil)
		return
	}
	var out vendorDTO
	err := a.inTx(r, func(q *store.Queries) error {
		v, err := q.CreateVendor(r.Context(), store.CreateVendorParams{Name: req.Name, ContactName: req.ContactName, Phone: req.Phone, Email: req.Email, Notes: req.Notes})
		if err != nil {
			return err
		}
		out = toVendorDTO(v, 0)
		return a.recordAudit(r, q, "vendors.create", "vendor", v.ID, nil, map[string]any{"name": v.Name})
	})
	a.finishVendor(w, r, err, http.StatusCreated, &out)
}

func (a *api) updateVendor(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "vendorID")
	if !ok {
		return
	}
	var req struct {
		RowVersion  int32            `json:"row_version"`
		Name        *string          `json:"name"`
		ContactName optional[string] `json:"contact_name"`
		Phone       optional[string] `json:"phone"`
		Email       optional[string] `json:"email"`
		Notes       optional[string] `json:"notes"`
	}
	if !decode(w, r, &req) {
		return
	}
	var out vendorDTO
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.GetVendor(r.Context(), id)
		if err != nil {
			return err
		}
		v := cur.Vendor
		f := vendorFields{Name: v.Name, ContactName: req.ContactName.or(v.ContactName), Phone: req.Phone.or(v.Phone), Email: req.Email.or(v.Email), Notes: req.Notes.or(v.Notes)}
		if req.Name != nil {
			f.Name = *req.Name
		}
		if err := f.clean(); err != nil {
			return err
		}
		after, err := q.UpdateVendor(r.Context(), store.UpdateVendorParams{ID: id, Name: f.Name, ContactName: f.ContactName, Phone: f.Phone, Email: f.Email,
			Notes: f.Notes, ExpectedVersion: req.RowVersion})
		if err == pgx.ErrNoRows {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		out = toVendorDTO(after, cur.PartCount)
		return a.recordAudit(r, q, "vendors.update", "vendor", id, nil, map[string]any{"name_from": v.Name, "name_to": after.Name})
	})
	a.finishVendor(w, r, err, http.StatusOK, &out)
}

func (a *api) deleteVendor(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "vendorID")
	if !ok {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.GetVendor(r.Context(), id)
		if err != nil {
			return err
		}
		if _, err := q.DeleteVendor(r.Context(), id); err != nil {
			return err
		}
		return a.recordAudit(r, q, "vendors.delete", "vendor", id, nil, map[string]any{"name": cur.Vendor.Name})
	})
	a.finishCatalogDelete(w, r, err, "parts_vendor_id_fkey", "vendor_in_use", "Parts from this vendor are recorded, so it cannot be deleted.")
}
