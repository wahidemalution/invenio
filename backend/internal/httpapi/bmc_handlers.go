package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/bmc"
	"invenio/backend/internal/redfish"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

// BMC onboarding API (ADR-0007). Reads need inventory.read for the site;
// every write needs credentials.manage for the site. Passwords are sealed
// with the HPKE public key and never returned or logged.

// ---- Permission helpers -----------------------------------------------------

func (a *api) needCredManage(w http.ResponseWriter, r *http.Request, site uuid.UUID) bool {
	_, p := authFrom(r.Context())
	if p.Can(auth.PermCredentialsManage, site) {
		return true
	}
	if !p.Can(auth.PermInventoryRead, site) {
		notFound(w, r)
		return false
	}
	a.deny(w, r, auth.PermCredentialsManage, &site)
	return false
}

// ---- DTOs ---------------------------------------------------------------------

type managementCidrDTO struct {
	ID          string    `json:"id"`
	SiteID      string    `json:"site_id"`
	SiteCode    string    `json:"site_code"`
	Cidr        string    `json:"cidr"`
	Port        int32     `json:"port"`
	Description *string   `json:"description"`
	CreatedAt   time.Time `json:"created_at"`
}

func toCidrDTO(m store.ListManagementCidrsRow) managementCidrDTO {
	return managementCidrDTO{ID: m.ID.String(), SiteID: m.SiteID.String(), SiteCode: m.SiteCode, Cidr: m.Cidr.String(), Port: m.Port,
		Description: m.Description, CreatedAt: m.CreatedAt}
}

type bmcTLSDTO struct {
	Mode       string  `json:"mode"`
	ServerName *string `json:"server_name"`
	PinSHA256  *string `json:"pin_sha256"`
	CASHA256   *string `json:"ca_sha256"`
}

type bmcCredentialDTO struct {
	Username        string     `json:"username"`
	Version         int32      `json:"version"`
	LastValidatedAt *time.Time `json:"last_validated_at"`
	LastResult      *string    `json:"last_result"`
}

type bmcJobDTO struct {
	ID         string          `json:"id"`
	EndpointID string          `json:"endpoint_id"`
	Status     string          `json:"status"`
	Result     json.RawMessage `json:"result"`
	CreatedAt  time.Time       `json:"created_at"`
	StartedAt  *time.Time      `json:"started_at"`
	FinishedAt *time.Time      `json:"finished_at"`
}

func toJobDTO(j store.BmcJob) bmcJobDTO {
	res := json.RawMessage("null")
	if len(j.Result) > 0 {
		res = j.Result
	}
	return bmcJobDTO{ID: j.ID.String(), EndpointID: j.EndpointID.String(), Status: j.Status, Result: res,
		CreatedAt: j.CreatedAt, StartedAt: j.StartedAt, FinishedAt: j.FinishedAt}
}

type bmcEndpointDTO struct {
	ID                string           `json:"id"`
	DeviceID          string           `json:"device_id"`
	DeviceName        string           `json:"device_name"`
	SiteID            string           `json:"site_id"`
	Host              string           `json:"host"`
	Port              int32            `json:"port"`
	TLS               bmcTLSDTO        `json:"tls"`
	Credential        bmcCredentialDTO `json:"credential"`
	Status            string           `json:"status"`
	MonitoringEnabled bool             `json:"monitoring_enabled"`
	Connectivity      *string          `json:"connectivity"`
	Identity          json.RawMessage  `json:"identity"`
	Capabilities      json.RawMessage  `json:"capabilities"`
	SystemURI         *string          `json:"system_uri"`
	LastJob           *bmcJobDTO       `json:"last_job"`
	RowVersion        int32            `json:"row_version"`
	CreatedAt         time.Time        `json:"created_at"`
	UpdatedAt         time.Time        `json:"updated_at"`
}

func rawOrNull(b []byte) json.RawMessage {
	if len(b) == 0 {
		return json.RawMessage("null")
	}
	return b
}

// endpointView loads everything the DTO needs. Callers have checked scope.
func (a *api) endpointView(r *http.Request, q *store.Queries, id uuid.UUID) (bmcEndpointDTO, error) {
	e, err := q.GetBmcEndpoint(r.Context(), id)
	if err != nil {
		return bmcEndpointDTO{}, err
	}
	return a.endpointDTO(r, q, e)
}

func (a *api) endpointDTO(r *http.Request, q *store.Queries, e store.GetBmcEndpointRow) (bmcEndpointDTO, error) {
	cred, err := q.GetBmcCredential(r.Context(), e.CredentialID)
	if err != nil {
		return bmcEndpointDTO{}, err
	}
	out := bmcEndpointDTO{ID: e.ID.String(), DeviceID: e.DeviceID.String(), DeviceName: e.DeviceName, SiteID: e.SiteID.String(),
		Host: e.Host.String(), Port: e.Port, Status: e.Status, MonitoringEnabled: e.MonitoringEnabled, Connectivity: e.Connectivity,
		Identity: rawOrNull(e.Identity), Capabilities: rawOrNull(e.Capabilities), SystemURI: e.SystemUri, RowVersion: e.RowVersion,
		CreatedAt: e.CreatedAt, UpdatedAt: e.UpdatedAt,
		TLS:        bmcTLSDTO{Mode: e.TlsMode, ServerName: e.TlsServerName},
		Credential: bmcCredentialDTO{Username: cred.Username, Version: cred.CurrentVersion, LastValidatedAt: cred.LastValidatedAt, LastResult: cred.LastResult}}
	if len(e.TlsPinSha256) == 32 {
		var p [32]byte
		copy(p[:], e.TlsPinSha256)
		h := bmc.HexPin(p)
		out.TLS.PinSHA256 = &h
	}
	if e.TlsCaPem != nil {
		if sum, err := bmc.ParseCAPEM(*e.TlsCaPem); err == nil {
			out.TLS.CASHA256 = &sum
		}
	}
	if e.LastJobID != nil {
		j, err := q.GetBmcJob(r.Context(), *e.LastJobID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return out, err
		}
		if err == nil {
			d := toJobDTO(j)
			out.LastJob = &d
		}
	}
	return out, nil
}

// ---- Input validation ---------------------------------------------------------

type bmcTLSInput struct {
	Mode       string  `json:"mode"`
	CAPEM      *string `json:"ca_pem"`
	ServerName *string `json:"server_name"`
	PinSHA256  *string `json:"pin_sha256"`
}

type tlsSettings struct {
	mode       string
	caPEM      *string
	serverName *string
	pin        []byte
}

func invalidTLS(msg string) *txError {
	return invalidErr("invalid_tls", msg, map[string]any{"field": "tls"})
}

func parseTLSInput(in *bmcTLSInput) (tlsSettings, *txError) {
	if in == nil {
		return tlsSettings{}, invalidTLS("TLS trust is required: a CA bundle or a certificate pin.")
	}
	var s tlsSettings
	switch in.Mode {
	case redfish.TrustCA:
		if in.CAPEM == nil {
			return s, invalidTLS("Provide the CA bundle in PEM form.")
		}
		if _, err := bmc.ParseCAPEM(*in.CAPEM); err != nil {
			return s, invalidTLS("The CA bundle has no valid certificate.")
		}
		if in.PinSHA256 != nil && *in.PinSHA256 != "" {
			return s, invalidTLS("Choose either a CA bundle or a pin, not both.")
		}
		s.mode, s.caPEM = redfish.TrustCA, in.CAPEM
		if in.ServerName != nil && strings.TrimSpace(*in.ServerName) != "" {
			n := strings.TrimSpace(*in.ServerName)
			if len(n) > 253 || strings.ContainsFunc(n, func(c rune) bool { return c <= ' ' || c == '/' || c > unicode.MaxASCII }) {
				return s, invalidTLS("The server name is not a valid host name.")
			}
			s.serverName = &n
		}
	case redfish.TrustPin:
		if in.PinSHA256 == nil {
			return s, invalidTLS("Provide the certificate pin (SHA-256 of the public key).")
		}
		if in.CAPEM != nil || (in.ServerName != nil && *in.ServerName != "") {
			return s, invalidTLS("A pin cannot be combined with a CA bundle or server name.")
		}
		p, err := bmc.ParsePin(*in.PinSHA256)
		if err != nil {
			return s, invalidTLS("The pin must be 64 hexadecimal digits.")
		}
		s.mode, s.pin = redfish.TrustPin, p[:]
	default:
		return s, invalidTLS("TLS mode must be ca or pin.")
	}
	return s, nil
}

func validUsername(u string) (string, *txError) {
	u = strings.TrimSpace(u)
	if u == "" || utf8.RuneCountInString(u) > 128 || strings.ContainsFunc(u, unicode.IsControl) {
		return "", invalidErr("credential_required", "Enter the BMC username and password for this device.", map[string]any{"field": "credential.username"})
	}
	return u, nil
}

func validPassword(p string) *txError {
	if p == "" || len(p) > 256 {
		return invalidErr("credential_required", "Enter the BMC username and password for this device.", map[string]any{"field": "credential.password"})
	}
	return nil
}

func validPort(p *int32) (int32, *txError) {
	if p == nil {
		return 443, nil
	}
	if *p < 1 || *p > 65535 {
		return 0, invalidErr("validation_failed", "Port must be between 1 and 65535.", map[string]any{"field": "port"})
	}
	return *p, nil
}

// checkScope validates the target against the site's approved CIDRs.
func checkScope(r *http.Request, q *store.Queries, site uuid.UUID, host netip.Addr, port int32) error {
	rows, err := q.SiteManagementCidrs(r.Context(), site)
	if err != nil {
		return err
	}
	ap := netip.AddrPortFrom(host, uint16(port))
	var verr error = redfish.ErrOutOfScope
	for _, c := range rows {
		verr = redfish.ValidateTarget(ap, redfish.StaticScope([]netip.Prefix{c.Cidr}, uint16(c.Port)))
		if verr == nil || errors.Is(verr, redfish.ErrForbiddenAddress) {
			break
		}
	}
	switch {
	case verr == nil:
		return nil
	case errors.Is(verr, redfish.ErrForbiddenAddress):
		return invalidErr("forbidden_address", "This address class is never allowed for BMC traffic.", map[string]any{"field": "host"})
	default:
		return invalidErr("out_of_scope", "The address and port are not inside an approved management network of this site.", map[string]any{"field": "host"})
	}
}

// sealCredential encrypts the password for the collector only (ADR-0004).
func (a *api) sealCredential(r *http.Request, q *store.Queries, id uuid.UUID, version int32, password string) error {
	if a.d.BMCSealer == nil {
		return errors.New("BMC sealing key not configured")
	}
	plain := []byte(password)
	defer clear(plain)
	env, err := secrets.Seal(a.d.BMCSealer, id, version, secrets.PurposeBMCMonitor, plain)
	if err != nil {
		return err
	}
	return q.InsertSecretEnvelope(r.Context(), store.InsertSecretEnvelopeParams{ID: env.ID, Version: env.Version, Purpose: string(env.Purpose),
		Alg: env.Alg, KeyID: env.KeyID, WrappedDek: env.WrappedDEK, Nonce: env.Nonce, Ciphertext: env.Ciphertext})
}

// enqueueTest queues a test for the endpoint's current version, cancelling
// any older queued or running job when the target changed.
func (a *api) enqueueTest(r *http.Request, q *store.Queries, e store.BmcEndpoint, cancelOld bool) (store.BmcJob, bool, error) {
	if cancelOld {
		if _, err := q.CancelActiveBmcJobs(r.Context(), e.ID); err != nil {
			return store.BmcJob{}, false, err
		}
		// The target changed and monitoring was switched off: stop polling.
		if err := q.DeletePollSchedules(r.Context(), e.ID); err != nil {
			return store.BmcJob{}, false, err
		}
	}
	cred, err := q.GetBmcCredential(r.Context(), e.CredentialID)
	if err != nil {
		return store.BmcJob{}, false, err
	}
	_, p := authFrom(r.Context())
	j, err := q.EnqueueBmcJob(r.Context(), store.EnqueueBmcJobParams{EndpointID: e.ID, SiteID: e.SiteID, EndpointRowVersion: e.RowVersion,
		CredentialVersion: cred.CurrentVersion, RequestedBy: &p.UserID})
	if errors.Is(err, pgx.ErrNoRows) {
		j, err = q.GetActiveBmcJob(r.Context(), e.ID)
		return j, false, err
	}
	if err != nil {
		return j, false, err
	}
	if err := q.SetBmcEndpointLastJob(r.Context(), store.SetBmcEndpointLastJobParams{ID: e.ID, LastJobID: &j.ID}); err != nil {
		return j, false, err
	}
	return j, true, nil
}

var bmcConflicts = []dbConflict{
	{"23505", "bmc_endpoints_device_unique", "endpoint_exists", "This device already has a BMC endpoint."},
	{"23505", "bmc_endpoints_host_port_unique", "host_port_in_use", "Another device already uses this BMC address and port."},
	{"23505", "management_cidrs_unique", "cidr_exists", "This network and port are already approved for the site."},
	{"23505", "devices_serial_verified_unique", "serial_in_use", "Another device already has this verified serial number. Resolve the duplicate first."},
	{"23514", "bmc_endpoints_monitoring_needs_ready", "not_ready", "Monitoring can be enabled only after a successful test and identity check."},
}

func (a *api) finishBMC(w http.ResponseWriter, r *http.Request, err error, status int, body func() any) {
	if err != nil {
		state, name := pgViolation(err)
		for _, c := range bmcConflicts {
			if c.state == state && c.constraint == name {
				WriteError(w, r, http.StatusConflict, c.code, c.msg, nil)
				return
			}
		}
	}
	a.finishIPAM(w, r, err, status, body)
}

// ---- Management CIDRs ---------------------------------------------------------

func (a *api) listManagementCidrs(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	siteID, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	rows, err := a.d.Auth.Queries().ListManagementCidrs(r.Context(), store.ListManagementCidrsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		Items []managementCidrDTO `json:"items"`
	}{Items: []managementCidrDTO{}}
	for _, m := range rows {
		out.Items = append(out.Items, toCidrDTO(m))
	}
	writeJSON(w, http.StatusOK, out)
}

type createCidrRequest struct {
	SiteID      string  `json:"site_id"`
	Cidr        string  `json:"cidr"`
	Port        *int32  `json:"port"`
	Description *string `json:"description"`
}

func (a *api) createManagementCidr(w http.ResponseWriter, r *http.Request) {
	var req createCidrRequest
	if !decode(w, r, &req) {
		return
	}
	site, err := uuid.Parse(req.SiteID)
	if err != nil {
		invalid(w, r, "site_id", "Must be a UUID.")
		return
	}
	if !a.needCredManage(w, r, site) {
		return
	}
	prefix, err := bmc.ValidateCIDR(req.Cidr)
	switch {
	case errors.Is(err, bmc.ErrTooBroad):
		WriteError(w, r, http.StatusUnprocessableEntity, "cidr_too_broad", "The network must be /8 or narrower (IPv4) or /32 or narrower (IPv6).", map[string]any{"field": "cidr"})
		return
	case errors.Is(err, bmc.ErrForbidden):
		WriteError(w, r, http.StatusUnprocessableEntity, "forbidden_address", "This address class is never allowed for BMC traffic.", map[string]any{"field": "cidr"})
		return
	case err != nil:
		invalid(w, r, "cidr", "Enter a canonical network such as 192.0.2.0/24.")
		return
	}
	port, te := validPort(req.Port)
	if te != nil {
		WriteError(w, r, te.status, te.code, te.message, te.details)
		return
	}
	desc, fe := validDescription(req.Description)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	_, p := authFrom(r.Context())
	var out store.GetManagementCidrRow
	err = a.inTx(r, func(q *store.Queries) error {
		if _, err := q.GetSite(r.Context(), site); err != nil {
			return err
		}
		c, err := q.CreateManagementCidr(r.Context(), store.CreateManagementCidrParams{SiteID: site, Cidr: prefix, Port: port, Description: desc, CreatedBy: &p.UserID})
		if err != nil {
			return err
		}
		if out, err = q.GetManagementCidr(r.Context(), c.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "bmc.cidr.created", "management_cidr", c.ID, &site, map[string]any{"cidr": prefix.String(), "port": port})
	})
	a.finishBMC(w, r, err, http.StatusCreated, func() any { return toCidrDTO(store.ListManagementCidrsRow(out)) })
}

func (a *api) deleteManagementCidr(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "cidrID")
	if !ok {
		return
	}
	cur, err := a.d.Auth.Queries().GetManagementCidr(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	err = a.inTx(r, func(q *store.Queries) error {
		if err := q.DeleteManagementCidr(r.Context(), id); err != nil {
			return err
		}
		return a.recordAudit(r, q, "bmc.cidr.deleted", "management_cidr", id, &cur.SiteID, map[string]any{"cidr": cur.Cidr.String(), "port": cur.Port})
	})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- Endpoints ----------------------------------------------------------------

func (a *api) loadEndpoint(w http.ResponseWriter, r *http.Request) (store.GetBmcEndpointRow, bool) {
	id, ok := parseID(w, r, "endpointID")
	if !ok {
		return store.GetBmcEndpointRow{}, false
	}
	e, err := a.d.Auth.Queries().GetBmcEndpoint(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return e, false
	}
	if err != nil {
		a.internal(w, r, err)
		return e, false
	}
	return e, a.canRead(w, r, e.SiteID)
}

func (a *api) getBmcEndpoint(w http.ResponseWriter, r *http.Request) {
	e, ok := a.loadEndpoint(w, r)
	if !ok {
		return
	}
	out, err := a.endpointDTO(r, a.d.Auth.Queries(), e)
	a.finish(w, r, err, http.StatusOK, func() any { return out })
}

func (a *api) listBmcEndpoints(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	siteID, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	q := a.d.Auth.Queries()
	rows, err := q.ListBmcEndpoints(r.Context(), store.ListBmcEndpointsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID,
		Status: ptrIf(r.URL.Query().Get("status")), AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[bmcEndpointDTO]{Items: []bmcEndpointDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(strings.ToLower(rows[i-1].DeviceName), rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		d, err := a.endpointDTO(r, q, listRowToEndpoint(m))
		if err != nil {
			a.internal(w, r, err)
			return
		}
		out.Items = append(out.Items, d)
	}
	writeJSON(w, http.StatusOK, out)
}

func listRowToEndpoint(m store.ListBmcEndpointsRow) store.GetBmcEndpointRow {
	return store.GetBmcEndpointRow{ID: m.ID, DeviceID: m.DeviceID, SiteID: m.SiteID, Host: m.Host, Port: m.Port, TlsMode: m.TlsMode,
		TlsCaPem: m.TlsCaPem, TlsServerName: m.TlsServerName, TlsPinSha256: m.TlsPinSha256, CredentialID: m.CredentialID, Status: m.Status,
		MonitoringEnabled: m.MonitoringEnabled, Connectivity: m.Connectivity, Identity: m.Identity, Capabilities: m.Capabilities,
		SystemUri: m.SystemUri, LastJobID: m.LastJobID, ReviewedJobID: m.ReviewedJobID, ArchivedAt: m.ArchivedAt, RowVersion: m.RowVersion,
		CreatedBy: m.CreatedBy, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt, DeviceName: m.DeviceName}
}

func (a *api) getDeviceBmc(w http.ResponseWriter, r *http.Request) {
	devID, ok := parseID(w, r, "deviceID")
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	dev, err := q.GetDevice(r.Context(), devID)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if !a.canRead(w, r, dev.SiteID) {
		return
	}
	e, err := q.GetBmcEndpointByDevice(r.Context(), devID)
	if errors.Is(err, pgx.ErrNoRows) {
		WriteError(w, r, http.StatusNotFound, "bmc_not_configured", "This device has no BMC endpoint yet.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out, err := a.endpointDTO(r, q, store.GetBmcEndpointRow(e))
	a.finish(w, r, err, http.StatusOK, func() any { return out })
}

type bmcCredentialInput struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type createBmcRequest struct {
	Host       string              `json:"host"`
	Port       *int32              `json:"port"`
	TLS        *bmcTLSInput        `json:"tls"`
	Credential *bmcCredentialInput `json:"credential"`
}

func writeTxErr(w http.ResponseWriter, r *http.Request, te *txError) {
	WriteError(w, r, te.status, te.code, te.message, te.details)
}

func (a *api) createDeviceBmc(w http.ResponseWriter, r *http.Request) {
	devID, ok := parseID(w, r, "deviceID")
	if !ok {
		return
	}
	var req createBmcRequest
	if !decode(w, r, &req) {
		return
	}
	q0 := a.d.Auth.Queries()
	dev, err := q0.GetDevice(r.Context(), devID)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if !a.needCredManage(w, r, dev.SiteID) {
		return
	}
	host, err := bmc.ParseHost(req.Host)
	if err != nil {
		invalid(w, r, "host", "Enter the BMC IP address, for example 192.0.2.11.")
		return
	}
	port, te := validPort(req.Port)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	tls, te := parseTLSInput(req.TLS)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	if req.Credential == nil {
		req.Credential = &bmcCredentialInput{}
	}
	user, te := validUsername(req.Credential.Username)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	if te := validPassword(req.Credential.Password); te != nil {
		writeTxErr(w, r, te)
		return
	}
	_, p := authFrom(r.Context())
	var out bmcEndpointDTO
	err = a.inTx(r, func(q *store.Queries) error {
		d, err := q.GetDeviceShared(r.Context(), devID)
		if err != nil {
			return err
		}
		if d.ArchivedAt != nil {
			return conflictErr("device_archived", "The device is archived.", nil)
		}
		if err := checkScope(r, q, d.SiteID, host, port); err != nil {
			return err
		}
		credID := uuid.New()
		if err := a.sealCredential(r, q, credID, 1, req.Credential.Password); err != nil {
			return err
		}
		if err := q.InsertBmcCredential(r.Context(), store.InsertBmcCredentialParams{SecretID: credID, Username: user, SiteID: d.SiteID, CreatedBy: &p.UserID}); err != nil {
			return err
		}
		e, err := q.InsertBmcEndpoint(r.Context(), store.InsertBmcEndpointParams{DeviceID: d.ID, SiteID: d.SiteID, Host: host, Port: port,
			TlsMode: tls.mode, TlsCaPem: tls.caPEM, TlsServerName: tls.serverName, TlsPinSha256: tls.pin, CredentialID: credID, CreatedBy: &p.UserID})
		if err != nil {
			return err
		}
		if _, _, err := a.enqueueTest(r, q, e, false); err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.endpoint.created", "bmc_endpoint", e.ID, &d.SiteID,
			map[string]any{"device_id": d.ID.String(), "host": host.String(), "port": port, "tls_mode": tls.mode, "username": user, "credential_version": 1}); err != nil {
			return err
		}
		out, err = a.endpointView(r, q, e.ID)
		return err
	})
	req.Credential.Password = ""
	a.finishBMC(w, r, err, http.StatusCreated, func() any { return out })
}

type updateBmcRequest struct {
	RowVersion int32        `json:"row_version"`
	Host       *string      `json:"host"`
	Port       *int32       `json:"port"`
	TLS        *bmcTLSInput `json:"tls"`
	// Credential is required when the address or port changes: the stored
	// password is never sent to a place its owner did not name.
	Credential *bmcCredentialInput `json:"credential"`
}

func (a *api) updateBmcEndpoint(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadEndpoint(w, r)
	if !ok || !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	var req updateBmcRequest
	if !decode(w, r, &req) {
		return
	}
	host, port := cur.Host, cur.Port
	if req.Host != nil {
		h, err := bmc.ParseHost(*req.Host)
		if err != nil {
			invalid(w, r, "host", "Enter the BMC IP address, for example 192.0.2.11.")
			return
		}
		host = h
	}
	if req.Port != nil {
		var te *txError
		if port, te = validPort(req.Port); te != nil {
			writeTxErr(w, r, te)
			return
		}
	}
	tls := tlsSettings{mode: cur.TlsMode, caPEM: cur.TlsCaPem, serverName: cur.TlsServerName, pin: cur.TlsPinSha256}
	if req.TLS != nil {
		var te *txError
		if tls, te = parseTLSInput(req.TLS); te != nil {
			writeTxErr(w, r, te)
			return
		}
	}
	if (host != cur.Host || port != cur.Port) && req.Credential == nil {
		WriteError(w, r, http.StatusUnprocessableEntity, "credential_required", "Enter the BMC username and password again when its address or port changes.", nil)
		return
	}
	var user string
	if req.Credential != nil {
		var te *txError
		if user, te = validUsername(req.Credential.Username); te == nil {
			te = validPassword(req.Credential.Password)
		}
		if te != nil {
			writeTxErr(w, r, te)
			return
		}
	}
	var out bmcEndpointDTO
	err := a.inTx(r, func(q *store.Queries) error {
		if err := checkScope(r, q, cur.SiteID, host, port); err != nil {
			return err
		}
		e, err := q.ResetBmcEndpoint(r.Context(), store.ResetBmcEndpointParams{ID: cur.ID, Host: host, Port: port, TlsMode: tls.mode,
			TlsCaPem: tls.caPEM, TlsServerName: tls.serverName, TlsPinSha256: tls.pin, RowVersion: req.RowVersion})
		if errors.Is(err, pgx.ErrNoRows) {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		if req.Credential != nil {
			if err := a.rotateCredential(r, q, e, user, req.Credential.Password); err != nil {
				return err
			}
		}
		if _, _, err := a.enqueueTest(r, q, e, true); err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.endpoint.updated", "bmc_endpoint", e.ID, &e.SiteID,
			map[string]any{"host": host.String(), "port": port, "tls_mode": tls.mode, "tls_changed": req.TLS != nil}); err != nil {
			return err
		}
		out, err = a.endpointView(r, q, e.ID)
		return err
	})
	if req.Credential != nil {
		req.Credential.Password = ""
	}
	a.finishBMC(w, r, err, http.StatusOK, func() any { return out })
}

// rotateCredential stores a new version of an endpoint's credential.
func (a *api) rotateCredential(r *http.Request, q *store.Queries, e store.BmcEndpoint, user, password string) error {
	cred, err := q.BumpBmcCredential(r.Context(), store.BumpBmcCredentialParams{SecretID: e.CredentialID, Username: user})
	if err != nil {
		return err
	}
	if n, err := q.TransitionBmcSecret(r.Context(), store.TransitionBmcSecretParams{ID: e.CredentialID, FromStatus: "active", ToStatus: "superseded"}); err != nil || n != 1 {
		if err == nil {
			err = errors.New("active BMC credential envelope missing")
		}
		return err
	}
	if err := a.sealCredential(r, q, e.CredentialID, cred.CurrentVersion, password); err != nil {
		return err
	}
	return a.recordAudit(r, q, "bmc.credential.replaced", "bmc_endpoint", e.ID, &e.SiteID,
		map[string]any{"username": user, "credential_version": cred.CurrentVersion})
}

type replaceCredentialRequest struct {
	RowVersion int32  `json:"row_version"`
	Username   string `json:"username"`
	Password   string `json:"password"`
}

func (a *api) replaceBmcCredential(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadEndpoint(w, r)
	if !ok || !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	var req replaceCredentialRequest
	if !decode(w, r, &req) {
		return
	}
	user, te := validUsername(req.Username)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	if te := validPassword(req.Password); te != nil {
		writeTxErr(w, r, te)
		return
	}
	var out bmcEndpointDTO
	err := a.inTx(r, func(q *store.Queries) error {
		e, err := q.ResetBmcEndpoint(r.Context(), store.ResetBmcEndpointParams{ID: cur.ID, Host: cur.Host, Port: cur.Port, TlsMode: cur.TlsMode,
			TlsCaPem: cur.TlsCaPem, TlsServerName: cur.TlsServerName, TlsPinSha256: cur.TlsPinSha256, RowVersion: req.RowVersion})
		if errors.Is(err, pgx.ErrNoRows) {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		if err := a.rotateCredential(r, q, e, user, req.Password); err != nil {
			return err
		}
		if _, _, err := a.enqueueTest(r, q, e, true); err != nil {
			return err
		}
		out, err = a.endpointView(r, q, e.ID)
		return err
	})
	req.Password = ""
	a.finishBMC(w, r, err, http.StatusOK, func() any { return out })
}

func (a *api) archiveBmcEndpoint(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadEndpoint(w, r)
	if !ok || !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	ver, err := strconv.ParseInt(r.URL.Query().Get("row_version"), 10, 32)
	if err != nil {
		invalid(w, r, "row_version", "row_version is required.")
		return
	}
	err = a.inTx(r, func(q *store.Queries) error {
		e, err := q.ArchiveBmcEndpoint(r.Context(), store.ArchiveBmcEndpointParams{ID: cur.ID, RowVersion: int32(ver)})
		if errors.Is(err, pgx.ErrNoRows) {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		if _, err := q.CancelActiveBmcJobs(r.Context(), e.ID); err != nil {
			return err
		}
		if err := q.DeletePollSchedules(r.Context(), e.ID); err != nil {
			return err
		}
		if _, err := q.TransitionBmcSecret(r.Context(), store.TransitionBmcSecretParams{ID: e.CredentialID, FromStatus: "active", ToStatus: "revoked"}); err != nil {
			return err
		}
		return a.recordAudit(r, q, "bmc.endpoint.archived", "bmc_endpoint", e.ID, &e.SiteID, map[string]any{"host": e.Host.String()})
	})
	if err != nil {
		a.finishBMC(w, r, err, http.StatusNoContent, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) testBmcEndpoint(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadEndpoint(w, r)
	if !ok || !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	var (
		job     store.BmcJob
		created bool
	)
	err := a.inTx(r, func(q *store.Queries) error {
		e, err := q.LockBmcEndpoint(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		if job, created, err = a.enqueueTest(r, q, e, false); err != nil {
			return err
		}
		if !created {
			return nil
		}
		return a.recordAudit(r, q, "bmc.test.requested", "bmc_endpoint", e.ID, &e.SiteID, map[string]any{"job_id": job.ID.String()})
	})
	status := http.StatusOK
	if created {
		status = http.StatusAccepted
	}
	a.finishBMC(w, r, err, status, func() any { return toJobDTO(job) })
}

func (a *api) getBmcJob(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "jobID")
	if !ok {
		return
	}
	j, err := a.d.Auth.Queries().GetBmcJob(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if !a.canRead(w, r, j.SiteID) {
		return
	}
	writeJSON(w, http.StatusOK, toJobDTO(j))
}

type reviewBmcRequest struct {
	JobID        string `json:"job_id"`
	SystemURI    string `json:"system_uri"`
	SerialAction string `json:"serial_action"`
}

func (a *api) reviewBmcEndpoint(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadEndpoint(w, r)
	if !ok || !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	var req reviewBmcRequest
	if !decode(w, r, &req) {
		return
	}
	jobID, err := uuid.Parse(req.JobID)
	if err != nil {
		invalid(w, r, "job_id", "Must be a UUID.")
		return
	}
	if req.SerialAction != "confirm_inventory" && req.SerialAction != "adopt_discovered" {
		invalid(w, r, "serial_action", "serial_action must be confirm_inventory or adopt_discovered.")
		return
	}
	stale := conflictErr("review_stale", "A newer test result exists. Review the latest result.", nil)
	var out bmcEndpointDTO
	err = a.inTx(r, func(q *store.Queries) error {
		e, err := q.LockBmcEndpoint(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		if e.LastJobID == nil || *e.LastJobID != jobID || e.Status != "needs_review" {
			return stale
		}
		j, err := q.GetBmcJob(r.Context(), jobID)
		if err != nil {
			return err
		}
		if j.Status != "succeeded" || len(j.Result) == 0 {
			return stale
		}
		var res struct {
			Discovery *struct {
				Systems []json.RawMessage `json:"systems"`
			} `json:"discovery"`
		}
		if err := json.Unmarshal(j.Result, &res); err != nil || res.Discovery == nil {
			return stale
		}
		var chosen json.RawMessage
		var sys bmc.System
		for _, raw := range res.Discovery.Systems {
			var s bmc.System
			if json.Unmarshal(raw, &s) == nil && s.URI == req.SystemURI {
				chosen, sys = raw, s
			}
		}
		if chosen == nil {
			return invalidErr("invalid_system", "Choose one of the systems found by the latest test.", map[string]any{"field": "system_uri"})
		}
		dev, err := q.GetDeviceShared(r.Context(), e.DeviceID)
		if err != nil {
			return err
		}
		details := map[string]any{"job_id": jobID.String(), "system_uri": sys.URI, "serial_action": req.SerialAction}
		switch req.SerialAction {
		case "confirm_inventory":
			if dev.SerialNumber == nil || strings.TrimSpace(*dev.SerialNumber) == "" {
				return invalidErr("inventory_serial_missing", "The device has no serial number to confirm. Adopt the discovered identity instead.", nil)
			}
		case "adopt_discovered":
			serial := bmc.AdoptedSerial(sys)
			if serial == nil {
				return invalidErr("no_discovered_serial", "The BMC reported no serial or service tag for this system.", nil)
			}
			if _, err := q.AdoptDeviceSerial(r.Context(), store.AdoptDeviceSerialParams{ID: dev.ID, SerialNumber: serial}); err != nil {
				return err
			}
			details["adopted_serial"] = *serial
		}
		uri := sys.URI
		if _, err := q.ResolveBmcReview(r.Context(), store.ResolveBmcReviewParams{ID: e.ID, SystemUri: &uri, Identity: chosen, ReviewedJobID: &jobID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return stale
			}
			return err
		}
		if err := a.recordAudit(r, q, "bmc.review.resolved", "bmc_endpoint", e.ID, &e.SiteID, details); err != nil {
			return err
		}
		out, err = a.endpointView(r, q, e.ID)
		return err
	})
	a.finishBMC(w, r, err, http.StatusOK, func() any { return out })
}

type setMonitoringRequest struct {
	RowVersion int32 `json:"row_version"`
	Enabled    bool  `json:"enabled"`
}

func (a *api) setBmcMonitoring(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadEndpoint(w, r)
	if !ok || !a.needCredManage(w, r, cur.SiteID) {
		return
	}
	var req setMonitoringRequest
	if !decode(w, r, &req) {
		return
	}
	var out bmcEndpointDTO
	err := a.inTx(r, func(q *store.Queries) error {
		e, err := q.LockBmcEndpoint(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		if req.Enabled && e.Status != "ready" {
			return conflictErr("not_ready", "Monitoring can be enabled only after a successful test and identity check.", map[string]any{"status": e.Status})
		}
		if _, err := q.SetBmcMonitoring(r.Context(), store.SetBmcMonitoringParams{ID: e.ID, MonitoringEnabled: req.Enabled, RowVersion: req.RowVersion}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errStaleRow
			}
			return err
		}
		if req.Enabled {
			err = q.EnablePollSchedules(r.Context(), store.EnablePollSchedulesParams{EndpointID: e.ID, SiteID: e.SiteID})
		} else {
			err = q.DeletePollSchedules(r.Context(), e.ID)
		}
		if err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.monitoring.changed", "bmc_endpoint", e.ID, &e.SiteID, map[string]any{"enabled": req.Enabled}); err != nil {
			return err
		}
		out, err = a.endpointView(r, q, e.ID)
		return err
	})
	a.finishBMC(w, r, err, http.StatusOK, func() any { return out })
}
