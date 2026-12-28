package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"invenio/backend/internal/audit"
	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

// ---- Sites (minimal for M1 site scoping; M2 extends) -----------------------

type siteDTO struct {
	ID       string  `json:"id"`
	Code     string  `json:"code"`
	Name     string  `json:"name"`
	Timezone string  `json:"timezone"`
	Address  *string `json:"address"`
	Status   string  `json:"status"`
	// AllowHalfDepth is the site policy for half-depth equipment.
	AllowHalfDepth bool      `json:"allow_half_depth"`
	RowVersion     int32     `json:"row_version"`
	CreatedAt      time.Time `json:"created_at"`
}

func toSiteDTO(s store.Site) siteDTO {
	return siteDTO{ID: s.ID.String(), Code: s.Code, Name: s.Name, Timezone: s.Timezone, Address: s.Address,
		Status: s.Status, AllowHalfDepth: s.AllowHalfDepth, RowVersion: s.RowVersion, CreatedAt: s.CreatedAt}
}

func (a *api) listSites(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListSites(r.Context(), store.ListSitesParams{
		AllSites: sc.All, SiteIds: nonNil(sc.Sites), AfterCode: r.URL.Query().Get("cursor"), PageLimit: limit + 1,
	})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[siteDTO]{Items: []siteDTO{}}
	for i, s := range rows {
		if int32(i) == limit {
			c := rows[i-1].Code
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toSiteDTO(s))
	}
	writeJSON(w, http.StatusOK, out)
}

func nonNil(ids []uuid.UUID) []uuid.UUID {
	if ids == nil {
		return []uuid.UUID{}
	}
	return ids
}

func parseID(w http.ResponseWriter, r *http.Request, param string) (uuid.UUID, bool) {
	id, err := uuid.Parse(chi.URLParam(r, param))
	if err != nil {
		WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		return uuid.Nil, false
	}
	return id, true
}

func (a *api) getSite(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	id, ok := parseID(w, r, "siteID")
	if !ok {
		return
	}
	// Out-of-scope and nonexistent look identical (404), plan section 13.
	if !p.Can(auth.PermInventoryRead, id) {
		WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		return
	}
	s, err := a.d.Auth.Queries().GetSite(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, toSiteDTO(s))
}

type createSiteRequest struct {
	Code     string  `json:"code"`
	Name     string  `json:"name"`
	Timezone string  `json:"timezone"`
	Address  *string `json:"address"`
	Status   string  `json:"status"`
}

var siteCodePattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9-]{0,31}$`)

func (a *api) createSite(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	var req createSiteRequest
	if !decode(w, r, &req) {
		return
	}
	req.Code = strings.ToUpper(strings.TrimSpace(req.Code))
	req.Name = strings.TrimSpace(req.Name)
	if req.Timezone == "" {
		req.Timezone = "Asia/Jakarta"
	}
	if req.Status == "" {
		req.Status = "active"
	}
	switch {
	case !siteCodePattern.MatchString(req.Code):
		invalid(w, r, "code", "Code must be 1 to 32 characters: A-Z, 0-9 and hyphen.")
		return
	case req.Name == "" || utf8.RuneCountInString(req.Name) > 200:
		invalid(w, r, "name", "Name must be 1 to 200 characters.")
		return
	case !validTimezone(req.Timezone):
		invalid(w, r, "timezone", "Timezone must be an IANA name such as Asia/Jakarta.")
		return
	case req.Status != "planned" && req.Status != "active" && req.Status != "decommissioned":
		invalid(w, r, "status", "Status must be planned, active or decommissioned.")
		return
	}
	m := a.meta(r)
	var site store.Site
	err := pgx.BeginFunc(r.Context(), a.d.Pool, func(tx pgx.Tx) error {
		q := a.d.Auth.Queries().WithTx(tx)
		var err error
		site, err = q.CreateSite(r.Context(), store.CreateSiteParams{Code: req.Code, Name: req.Name, Timezone: req.Timezone, Address: req.Address, Status: req.Status})
		if err != nil {
			return err
		}
		return audit.Record(r.Context(), q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "sites.create",
			EntityType: "site", EntityID: site.ID.String(), SiteID: &site.ID, Result: audit.Success,
			RequestID: m.RequestID, IP: m.IP, Details: map[string]any{"code": site.Code}})
	})
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		WriteError(w, r, http.StatusConflict, "site_code_taken", "A site with this code already exists.", map[string]any{"code": req.Code})
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, toSiteDTO(site))
}

func validTimezone(tz string) bool {
	if tz == "" || len(tz) > 64 {
		return false
	}
	_, err := time.LoadLocation(tz)
	return err == nil
}

// ---- Users and grants (users.manage, global) -------------------------------

func toUserDTO(u store.User) userDTO {
	return userDTO{ID: u.ID.String(), Username: u.Username, DisplayName: u.DisplayName,
		MustChangePassword: u.MustChangePassword, MFAEnabled: u.MfaEnabled, DisabledAt: u.DisabledAt, LastLoginAt: u.LastLoginAt}
}

func (a *api) listUsers(w http.ResponseWriter, r *http.Request) {
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListUsers(r.Context(), store.ListUsersParams{AfterUsername: r.URL.Query().Get("cursor"), PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[userDTO]{Items: []userDTO{}}
	for i, u := range rows {
		if int32(i) == limit {
			c := rows[i-1].Username
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toUserDTO(u))
	}
	writeJSON(w, http.StatusOK, out)
}

type grantDTO struct {
	ID        string    `json:"id"`
	RoleKey   string    `json:"role_key"`
	RoleName  string    `json:"role_name"`
	SiteID    *string   `json:"site_id"`
	SiteCode  *string   `json:"site_code"`
	CreatedAt time.Time `json:"created_at"`
}

type userDetailDTO struct {
	userDTO
	Grants []grantDTO `json:"grants"`
}

func (a *api) getUser(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "userID")
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	u, err := q.GetUserByID(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	grants, err := q.ListRoleGrantsForUser(r.Context(), id)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := userDetailDTO{userDTO: toUserDTO(u), Grants: []grantDTO{}}
	for _, g := range grants {
		d := grantDTO{ID: g.ID.String(), RoleKey: g.RoleKey, RoleName: g.RoleName, SiteCode: g.SiteCode, CreatedAt: g.CreatedAt}
		if g.SiteID != nil {
			s := g.SiteID.String()
			d.SiteID = &s
		}
		out.Grants = append(out.Grants, d)
	}
	writeJSON(w, http.StatusOK, out)
}

type createUserRequest struct {
	Username          string `json:"username"`
	DisplayName       string `json:"display_name"`
	TemporaryPassword string `json:"temporary_password"`
}

func (a *api) createUser(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	var req createUserRequest
	if !decode(w, r, &req) {
		return
	}
	if auth.ValidateUsername(auth.NormalizeUsername(req.Username)) != nil {
		invalid(w, r, "username", "Username must be 2 to 64 characters: a-z, 0-9, dot, underscore, hyphen.")
		return
	}
	if auth.ValidatePasswordPolicy(req.TemporaryPassword) != nil {
		invalid(w, r, "temporary_password", "Password must be 12 to 256 characters.")
		return
	}
	u, err := a.d.Auth.CreateUser(r.Context(), p, req.Username, req.DisplayName, req.TemporaryPassword, a.meta(r))
	switch {
	case errors.Is(err, auth.ErrConflict):
		WriteError(w, r, http.StatusConflict, "username_taken", "This username is already in use.", nil)
	case errors.Is(err, auth.ErrInvalidInput):
		invalid(w, r, "display_name", "Display name must be 1 to 200 characters.")
	case err != nil:
		a.internal(w, r, err)
	default:
		writeJSON(w, http.StatusCreated, toUserDTO(u))
	}
}

type passwordResetRequest struct {
	TemporaryPassword string `json:"temporary_password"`
}

func (a *api) resetUserPassword(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	id, ok := parseID(w, r, "userID")
	if !ok {
		return
	}
	var req passwordResetRequest
	if !decode(w, r, &req) {
		return
	}
	if auth.ValidatePasswordPolicy(req.TemporaryPassword) != nil {
		invalid(w, r, "temporary_password", "Password must be 12 to 256 characters.")
		return
	}
	err := a.d.Auth.ResetPassword(r.Context(), p, id, req.TemporaryPassword, a.meta(r))
	if errors.Is(err, auth.ErrNotFound) {
		WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) setUserDisabled(disabled bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		_, p := authFrom(r.Context())
		id, ok := parseID(w, r, "userID")
		if !ok {
			return
		}
		u, err := a.d.Auth.SetDisabled(r.Context(), p, id, disabled, a.meta(r))
		switch {
		case errors.Is(err, auth.ErrNotFound):
			WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		case errors.Is(err, auth.ErrConflict):
			WriteError(w, r, http.StatusConflict, "cannot_disable_self", "You cannot disable your own account.", nil)
		case err != nil:
			a.internal(w, r, err)
		default:
			writeJSON(w, http.StatusOK, toUserDTO(u))
		}
	}
}

type grantRequest struct {
	RoleKey string  `json:"role_key"`
	SiteID  *string `json:"site_id"`
}

func (a *api) grantRole(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	id, ok := parseID(w, r, "userID")
	if !ok {
		return
	}
	var req grantRequest
	if !decode(w, r, &req) {
		return
	}
	var site *uuid.UUID
	if req.SiteID != nil {
		s, err := uuid.Parse(*req.SiteID)
		if err != nil {
			invalid(w, r, "site_id", "site_id must be a UUID or null for a global grant.")
			return
		}
		site = &s
	}
	gid, err := a.d.Auth.GrantRole(r.Context(), p, id, req.RoleKey, site, a.meta(r))
	switch {
	case errors.Is(err, auth.ErrInvalidInput):
		invalid(w, r, "role_key", "Unknown role.")
	case errors.Is(err, auth.ErrConflict):
		WriteError(w, r, http.StatusConflict, "grant_exists", "This grant already exists.", nil)
	case errors.Is(err, auth.ErrNotFound):
		WriteError(w, r, http.StatusNotFound, "not_found", "User or site does not exist.", nil)
	case err != nil:
		a.internal(w, r, err)
	default:
		writeJSON(w, http.StatusCreated, map[string]string{"id": gid.String()})
	}
}

func (a *api) revokeRole(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	uid, ok := parseID(w, r, "userID")
	if !ok {
		return
	}
	gid, ok := parseID(w, r, "grantID")
	if !ok {
		return
	}
	err := a.d.Auth.RevokeRole(r.Context(), p, uid, gid, a.meta(r))
	if errors.Is(err, auth.ErrNotFound) {
		WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type roleDTO struct {
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}

func (a *api) listRoles(w http.ResponseWriter, r *http.Request) {
	rows, err := a.d.Auth.Queries().ListRoles(r.Context())
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := []roleDTO{}
	for _, ro := range rows {
		out = append(out, roleDTO{Key: ro.Key, Name: ro.Name, Description: ro.Description, Permissions: ro.Permissions})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": out})
}

// ---- Audit -------------------------------------------------------------------

type auditDTO struct {
	ID            int64           `json:"id"`
	OccurredAt    time.Time       `json:"occurred_at"`
	ActorUserID   *string         `json:"actor_user_id"`
	ActorUsername *string         `json:"actor_username"`
	Action        string          `json:"action"`
	EntityType    *string         `json:"entity_type"`
	EntityID      *string         `json:"entity_id"`
	SiteID        *string         `json:"site_id"`
	Result        string          `json:"result"`
	RequestID     *string         `json:"request_id"`
	IP            *string         `json:"ip"`
	Details       json.RawMessage `json:"details"`
}

func (a *api) listAudit(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	full := p.ScopeFor(auth.PermAuditRead)
	siteScope := p.ScopeFor(auth.PermAuditReadSite)
	if full.Empty() && siteScope.Empty() {
		a.deny(w, r, auth.PermAuditRead, nil)
		return
	}
	before := int64(1<<63 - 1)
	if c := r.URL.Query().Get("cursor"); c != "" {
		n, err := strconv.ParseInt(c, 10, 64)
		if err != nil || n <= 0 {
			invalid(w, r, "cursor", "Invalid cursor.")
			return
		}
		before = n
	}
	since, until, ok := a.dateRange(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	number, ok := pageNumber(w, r)
	if !ok {
		return
	}
	search, names := searchTerm(r), r.URL.Query()["q_action"]
	if len(names) > 100 {
		invalid(w, r, "q_action", "At most 100 actions.")
		return
	}
	sites := append(append([]uuid.UUID{}, full.Sites...), siteScope.Sites...)
	rows, err := a.d.Auth.Queries().ListAuditEvents(r.Context(), store.ListAuditEventsParams{
		AllSites: full.All || siteScope.All, SiteIds: sites, SelfID: &p.UserID, BeforeID: before, PageLimit: limit + 1,
		Skip: (number - 1) * limit, Since: since, Until: until, Q: search, QActions: names,
	})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	total, err := a.d.Auth.Queries().CountAuditEvents(r.Context(), store.CountAuditEventsParams{
		AllSites: full.All || siteScope.All, SiteIds: sites, SelfID: &p.UserID, Since: since, Until: until, Q: search, QActions: names,
	})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		page[auditDTO]
		Total int32 `json:"total"`
	}{page[auditDTO]{Items: []auditDTO{}}, total}
	for i, e := range rows {
		if int32(i) == limit {
			c := strconv.FormatInt(rows[i-1].ID, 10)
			out.NextCursor = &c
			break
		}
		d := auditDTO{ID: e.ID, OccurredAt: e.OccurredAt, ActorUsername: e.ActorUsername, Action: e.Action,
			EntityType: e.EntityType, EntityID: e.EntityID, Result: e.Result, RequestID: e.RequestID, Details: e.Details}
		if e.ActorUserID != nil {
			s := e.ActorUserID.String()
			d.ActorUserID = &s
		}
		if e.SiteID != nil {
			s := e.SiteID.String()
			d.SiteID = &s
		}
		if e.Ip != nil {
			s := e.Ip.String()
			d.IP = &s
		}
		out.Items = append(out.Items, d)
	}
	writeJSON(w, http.StatusOK, out)
}

// dateRange reads ?from= and ?to= as whole days of the display timezone, both
// included; until is the first instant after the last day.
func (a *api) dateRange(w http.ResponseWriter, r *http.Request) (since, until *time.Time, ok bool) {
	loc, err := time.LoadLocation(a.d.DisplayTimezone)
	if err != nil {
		loc = time.UTC
	}
	day := func(name string, add int) (*time.Time, bool) {
		raw := r.URL.Query().Get(name)
		if raw == "" {
			return nil, true
		}
		d, err := time.ParseInLocation(isoDay, raw, loc)
		if err != nil {
			invalid(w, r, name, "Must be a date like 2026-12-31.")
			return nil, false
		}
		d = d.AddDate(0, 0, add)
		return &d, true
	}
	if since, ok = day("from", 0); !ok {
		return nil, nil, false
	}
	if until, ok = day("to", 1); !ok {
		return nil, nil, false
	}
	if since != nil && until != nil && !since.Before(*until) {
		invalid(w, r, "to", "Must not be before from.")
		return nil, nil, false
	}
	return since, until, true
}
