package httpapi

import (
	"context"
	"errors"
	"log/slog"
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
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
)

// Credential vault API (ADR-0018). This database holds what the pages show;
// the vault holds the passwords and has the last word on who uses what. Every
// change runs in one transaction here whose last step is the vault. When the
// transaction fails after that step, the vault's step is taken back.

const vaultTimeout = 10 * time.Second

type vaultUndo struct {
	fns []func(context.Context) error
}

// add registers how to take a vault step back. Call it before the step: a
// step whose answer was lost may have happened.
func (u *vaultUndo) add(fn func(context.Context) error) { u.fns = append(u.fns, fn) }

func (a *api) inVaultTx(r *http.Request, fn func(q *store.Queries, u *vaultUndo) error) error {
	return a.inVaultTxRaw(r, func(tx pgx.Tx, u *vaultUndo) error { return fn(store.New(tx), u) })
}

func (a *api) inVaultTxRaw(r *http.Request, fn func(tx pgx.Tx, u *vaultUndo) error) error {
	u := &vaultUndo{}
	err := a.inTxRaw(r, func(tx pgx.Tx) error { return fn(tx, u) })
	if err != nil {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), vaultTimeout)
		defer cancel()
		for i := len(u.fns) - 1; i >= 0; i-- {
			if uerr := u.fns[i](ctx); uerr != nil && !errors.Is(uerr, vault.ErrNotFound) {
				a.d.Log.Warn("a vault change could not be taken back; the periodic comparison reports it", slog.String("error", uerr.Error()))
			}
		}
	}
	return err
}

// vaultErr maps a refusal of the vault to an API error.
func (a *api) vaultErr(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, vault.ErrUnavailable):
		return &txError{http.StatusServiceUnavailable, "vault_unavailable", "The credential vault does not answer. Nothing was changed.", nil}
	case errors.Is(err, vault.ErrInUse), errors.Is(err, vault.ErrDeviceTaken):
		return conflictErr("credential_in_use", "The credential is already used by a device.", nil)
	case errors.Is(err, vault.ErrRetired), errors.Is(err, vault.ErrNotActive):
		return conflictErr("credential_not_available", "The credential is retired or not available.", nil)
	case errors.Is(err, vault.ErrVersion), errors.Is(err, vault.ErrNotFound), errors.Is(err, vault.ErrExists):
		return conflictErr("vault_mismatch", "The vault and the application disagree about this credential. Ask an administrator to check the vault.", nil)
	}
	return err
}

// forget removes a credential that this request created in the vault.
func (a *api) forget(ctx context.Context, id, device uuid.UUID) error {
	if _, err := a.d.Vault.Detach(ctx, id, device, nil); err != nil {
		return err
	}
	_, err := a.d.Vault.Retire(ctx, id, nil)
	return err
}

// ---- Targets ------------------------------------------------------------------

type bmcTarget struct {
	host netip.Addr
	port int32
	tls  tlsSettings
}

func targetOf(host netip.Addr, port int32, mode string, caPEM, serverName *string, pin []byte) bmcTarget {
	return bmcTarget{host: host, port: port, tls: tlsSettings{mode: mode, caPEM: caPEM, serverName: serverName, pin: pin}}
}

func (t bmcTarget) vault() vault.Target {
	return vault.Target{Host: t.host, Port: t.port, TLSMode: t.tls.mode, CAPEM: t.tls.caPEM, ServerName: t.tls.serverName, PinSHA256: vault.PinHex(t.tls.pin)}
}

func credentialTarget(c store.BmcCredential) (bmcTarget, bool) {
	if c.Host == nil || c.Port == nil || c.TlsMode == nil {
		return bmcTarget{}, false
	}
	return targetOf(*c.Host, *c.Port, *c.TlsMode, c.TlsCaPem, c.TlsServerName, c.TlsPinSha256), true
}

func credentialRow(id uuid.UUID, label string, site uuid.UUID, device *uuid.UUID, username string, t bmcTarget, user uuid.UUID) store.InsertBmcCredentialParams {
	status := vault.StatusAvailable
	if device != nil {
		status = vault.StatusInUse
	}
	return store.InsertBmcCredentialParams{SecretID: id, Username: username, SiteID: site, CreatedBy: &user, Label: label, Status: status, DeviceID: device,
		Host: &t.host, Port: &t.port, TlsMode: &t.tls.mode, TlsCaPem: t.tls.caPEM, TlsServerName: t.tls.serverName, TlsPinSha256: t.tls.pin}
}

func endpointRow(device, site, credential uuid.UUID, t bmcTarget, user uuid.UUID) store.InsertBmcEndpointParams {
	return store.InsertBmcEndpointParams{DeviceID: device, SiteID: site, Host: t.host, Port: t.port, TlsMode: t.tls.mode, TlsCaPem: t.tls.caPEM,
		TlsServerName: t.tls.serverName, TlsPinSha256: t.tls.pin, CredentialID: credential, CreatedBy: &user}
}

// ---- Input ----------------------------------------------------------------------

type credentialInput struct {
	label    string // "" chooses the default
	target   bmcTarget
	username string
	password []byte
}

func validLabel(s string) (string, *txError) {
	s = strings.TrimSpace(s)
	if s == "" || utf8.RuneCountInString(s) > 100 || strings.ContainsFunc(s, unicode.IsControl) {
		return "", invalidErr("validation_failed", "The label must be 1 to 100 characters.", map[string]any{"field": "credential.label"})
	}
	return s, nil
}

func parseCredential(host string, port *int32, tls *bmcTLSInput, c *bmcCredentialInput) (credentialInput, *txError) {
	var in credentialInput
	h, err := bmc.ParseHost(host)
	if err != nil {
		return in, invalidErr("validation_failed", "Enter the BMC IP address, for example 192.0.2.11.", map[string]any{"field": "host"})
	}
	in.target.host = h
	var te *txError
	if in.target.port, te = validPort(port); te != nil {
		return in, te
	}
	if in.target.tls, te = parseTLSInput(tls); te != nil {
		return in, te
	}
	if c == nil {
		c = &bmcCredentialInput{}
	}
	if c.Label != nil {
		if in.label, te = validLabel(*c.Label); te != nil {
			return in, te
		}
	}
	if in.username, te = validUsername(c.Username); te != nil {
		return in, te
	}
	if te = validPassword(c.Password); te != nil {
		return in, te
	}
	in.password = []byte(c.Password)
	c.Password = ""
	return in, nil
}

// defaultLabel is the device name with "-idrac"; device names are unique per
// site only, so a taken label gets the start of the credential's id.
func (a *api) defaultLabel(r *http.Request, q *store.Queries, device string, id uuid.UUID) (string, error) {
	name := []rune(device)
	if len(name) > 85 {
		name = name[:85]
	}
	label := string(name) + "-idrac"
	used, err := q.BmcCredentialLabelUsed(r.Context(), label)
	if used {
		label += "-" + id.String()[:8]
	}
	return label, err
}

// ---- Steps shared by the handlers -------------------------------------------------

func (a *api) seal(id uuid.UUID, site uuid.UUID, version int32, label string, t bmcTarget, username string, password []byte) (vault.Credential, error) {
	if a.d.VaultKey == nil || a.d.Vault == nil {
		return vault.Credential{}, errors.New("credential vault not configured")
	}
	sealed, err := vault.SealPassword(a.d.VaultKey, id, version, t.vault(), username, password)
	return vault.Credential{ID: id, Label: label, SiteID: site, Username: username, Version: version, Target: t.vault(), Sealed: sealed}, err
}

func (a *api) insertEndpoint(r *http.Request, q *store.Queries, d store.Device, cred store.BmcCredential, t bmcTarget, user uuid.UUID) (store.BmcEndpoint, error) {
	e, err := q.InsertBmcEndpoint(r.Context(), endpointRow(d.ID, d.SiteID, cred.SecretID, t, user))
	if err != nil {
		return e, err
	}
	if _, _, err := a.enqueueTest(r, q, e, false); err != nil {
		return e, err
	}
	return e, a.recordAudit(r, q, "bmc.endpoint.created", "bmc_endpoint", e.ID, &d.SiteID, map[string]any{"device_id": d.ID.String(), "host": t.host.String(),
		"port": t.port, "tls_mode": t.tls.mode, "username": cred.Username, "credential_version": cred.CurrentVersion, "credential_id": cred.SecretID.String(), "label": cred.Label})
}

// enrol registers a device's BMC with a credential entered on the spot.
func (a *api) enrol(r *http.Request, q *store.Queries, u *vaultUndo, d store.Device, in credentialInput) (store.BmcEndpoint, error) {
	var none store.BmcEndpoint
	_, p := authFrom(r.Context())
	if err := checkScope(r, q, d.SiteID, in.target.host, in.target.port); err != nil {
		return none, err
	}
	id, label := uuid.New(), in.label
	if label == "" {
		var err error
		if label, err = a.defaultLabel(r, q, d.Name, id); err != nil {
			return none, err
		}
	}
	sealed, err := a.seal(id, d.SiteID, 1, label, in.target, in.username, in.password)
	if err != nil {
		return none, err
	}
	cred, err := q.InsertBmcCredential(r.Context(), credentialRow(id, label, d.SiteID, &d.ID, in.username, in.target, p.UserID))
	if err != nil {
		return none, err
	}
	e, err := a.insertEndpoint(r, q, d, cred, in.target, p.UserID)
	if err != nil {
		return none, err
	}
	u.add(func(ctx context.Context) error { return a.forget(ctx, id, d.ID) })
	if _, err := a.d.Vault.Create(r.Context(), sealed, &p.UserID); err != nil {
		return none, a.vaultErr(err)
	}
	_, err = a.d.Vault.Bind(r.Context(), id, d.ID, &p.UserID)
	return e, a.vaultErr(err)
}

// useCredential registers a device's BMC with a stored credential. The row
// lock here and the vault's own rule both make sure only one device gets it.
func (a *api) useCredential(r *http.Request, q *store.Queries, u *vaultUndo, d store.Device, id uuid.UUID) (store.BmcEndpoint, error) {
	var none store.BmcEndpoint
	_, p := authFrom(r.Context())
	cred, err := q.LockBmcCredential(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (cred.SiteID != d.SiteID || cred.Status == vault.StatusRetired)) {
		return none, conflictErr("credential_not_available", "Choose an available credential of the device's site.", nil)
	}
	if err != nil {
		return none, err
	}
	if cred.Status != vault.StatusAvailable {
		return none, conflictErr("credential_in_use", "Another device already uses this credential.", nil)
	}
	t, ok := credentialTarget(cred)
	if !ok {
		return none, errors.New("available credential without a target")
	}
	if err := checkScope(r, q, d.SiteID, t.host, t.port); err != nil {
		return none, err
	}
	if cred, err = q.AttachBmcCredential(r.Context(), store.AttachBmcCredentialParams{SecretID: id, DeviceID: &d.ID}); err != nil {
		return none, err
	}
	e, err := a.insertEndpoint(r, q, d, cred, t, p.UserID)
	if err != nil {
		return none, err
	}
	u.add(func(ctx context.Context) error { _, err := a.d.Vault.Detach(ctx, id, d.ID, nil); return err })
	_, err = a.d.Vault.Bind(r.Context(), id, d.ID, &p.UserID)
	return e, a.vaultErr(err)
}

// releaseDevice ends the use of a credential whose endpoint was removed. The
// vault decides: never used means available again, used means retired.
func (a *api) releaseDevice(r *http.Request, q *store.Queries, e store.BmcEndpoint) error {
	cred, err := q.LockBmcCredential(r.Context(), e.CredentialID)
	if err != nil {
		return err
	}
	_, p := authFrom(r.Context())
	status := vault.StatusRetired
	if cred.InVault {
		m, err := a.d.Vault.Detach(r.Context(), cred.SecretID, e.DeviceID, &p.UserID)
		if err != nil {
			return a.vaultErr(err)
		}
		status = m.Status
	}
	return q.SetBmcCredentialStatus(r.Context(), store.SetBmcCredentialStatusParams{SecretID: cred.SecretID, Status: status})
}

// replaceSecret records the next version of a credential, for its current or
// a new target. The caller runs the returned step, which hands the password
// to the vault, as the last one of its transaction.
func (a *api) replaceSecret(r *http.Request, q *store.Queries, cred store.BmcCredential, t bmcTarget, username string, password []byte) (func() error, error) {
	_, p := authFrom(r.Context())
	if !cred.InVault {
		return nil, conflictErr("credential_not_imported", "This credential has not been moved to the vault yet. Run the vault import first.", nil)
	}
	sealed, err := a.seal(cred.SecretID, cred.SiteID, cred.CurrentVersion+1, cred.Label, t, username, password)
	if err != nil {
		return nil, err
	}
	next, err := q.ReplaceBmcCredential(r.Context(), store.ReplaceBmcCredentialParams{SecretID: cred.SecretID, Username: username, Host: &t.host, Port: &t.port,
		TlsMode: &t.tls.mode, TlsCaPem: t.tls.caPEM, TlsServerName: t.tls.serverName, TlsPinSha256: t.tls.pin})
	if err != nil {
		return nil, err
	}
	if err := a.recordAudit(r, q, "bmc.credential.replaced", "bmc_credential", cred.SecretID, &cred.SiteID,
		map[string]any{"label": cred.Label, "username": username, "credential_version": next.CurrentVersion, "host": t.host.String(), "port": t.port}); err != nil {
		return nil, err
	}
	return func() error {
		_, err := a.d.Vault.Replace(r.Context(), sealed, &p.UserID)
		return a.vaultErr(err)
	}, nil
}

// resetEndpoint gives an endpoint a new password, and possibly a new address
// or TLS trust. Everything observed before is forgotten and a test is queued.
func (a *api) resetEndpoint(w http.ResponseWriter, r *http.Request, cur store.GetBmcEndpointRow, ver int32, t bmcTarget, user, password, audit string) {
	user, te := validUsername(user)
	if te == nil {
		te = validPassword(password)
	}
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	pw := []byte(password)
	defer clear(pw)
	var out bmcEndpointDTO
	err := a.inVaultTx(r, func(q *store.Queries, _ *vaultUndo) error {
		ctx := r.Context()
		if err := checkScope(r, q, cur.SiteID, t.host, t.port); err != nil {
			return err
		}
		e, err := q.ResetBmcEndpoint(ctx, store.ResetBmcEndpointParams{ID: cur.ID, Host: t.host, Port: t.port, TlsMode: t.tls.mode,
			TlsCaPem: t.tls.caPEM, TlsServerName: t.tls.serverName, TlsPinSha256: t.tls.pin, RowVersion: ver})
		if errors.Is(err, pgx.ErrNoRows) {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		cred, err := q.LockBmcCredential(ctx, e.CredentialID)
		if err != nil {
			return err
		}
		if audit != "" {
			if err := a.recordAudit(r, q, audit, "bmc_endpoint", e.ID, &e.SiteID, map[string]any{"host": t.host.String(), "port": t.port, "tls_mode": t.tls.mode}); err != nil {
				return err
			}
		}
		send, err := a.replaceSecret(r, q, cred, t, user, pw)
		if err != nil {
			return err
		}
		if _, _, err := a.enqueueTest(r, q, e, true); err != nil {
			return err
		}
		if out, err = a.endpointView(r, q, e.ID); err != nil {
			return err
		}
		return send()
	})
	a.finishBMC(w, r, err, http.StatusOK, func() any { return out })
}

// ---- Credentials ------------------------------------------------------------------

type credentialDTO struct {
	ID              string     `json:"id"`
	Label           string     `json:"label"`
	SiteID          string     `json:"site_id"`
	SiteCode        string     `json:"site_code"`
	Status          string     `json:"status"`
	Username        string     `json:"username"`
	Version         int32      `json:"version"`
	Host            *string    `json:"host"`
	Port            *int32     `json:"port"`
	TLS             *bmcTLSDTO `json:"tls"`
	DeviceID        *string    `json:"device_id"`
	DeviceName      *string    `json:"device_name"`
	DeviceSerial    *string    `json:"device_serial"`
	InVault         bool       `json:"in_vault"`
	LastValidatedAt *time.Time `json:"last_validated_at"`
	LastResult      *string    `json:"last_result"`
	RetiredAt       *time.Time `json:"retired_at"`
	RowVersion      int32      `json:"row_version"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
}

func toCredentialDTO(c store.CredentialViewRow) credentialDTO {
	out := credentialDTO{ID: c.SecretID.String(), Label: c.Label, SiteID: c.SiteID.String(), SiteCode: c.SiteCode, Status: c.Status, Username: c.Username,
		Version: c.CurrentVersion, Port: c.Port, DeviceID: idStr(c.DeviceID), DeviceName: c.DeviceName, DeviceSerial: c.DeviceSerial, InVault: c.InVault,
		LastValidatedAt: c.LastValidatedAt, LastResult: c.LastResult, RetiredAt: c.RetiredAt, RowVersion: c.RowVersion, CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt}
	if c.Host != nil {
		h := c.Host.String()
		out.Host = &h
	}
	if c.TlsMode != nil {
		t := toTLSDTO(*c.TlsMode, c.TlsServerName, c.TlsPinSha256, c.TlsCaPem)
		out.TLS = &t
	}
	return out
}

func (a *api) loadCredential(w http.ResponseWriter, r *http.Request) (store.CredentialViewRow, bool) {
	id, ok := parseID(w, r, "credentialID")
	if !ok {
		return store.CredentialViewRow{}, false
	}
	c, err := a.d.Auth.Queries().CredentialView(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return c, false
	}
	if err != nil {
		a.internal(w, r, err)
		return c, false
	}
	return c, a.needCredManage(w, r, c.SiteID)
}

func (a *api) getCredential(w http.ResponseWriter, r *http.Request) {
	if c, ok := a.loadCredential(w, r); ok {
		writeJSON(w, http.StatusOK, toCredentialDTO(c))
	}
}

func (a *api) listCredentials(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermCredentialsManage)
	if sc.Empty() {
		a.deny(w, r, auth.PermCredentialsManage, nil)
		return
	}
	siteID, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	status := r.URL.Query().Get("status")
	if status != "" && status != vault.StatusAvailable && status != vault.StatusInUse && status != vault.StatusRetired {
		invalid(w, r, "status", "Unknown status.")
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	number := 1
	if raw := r.URL.Query().Get("page"); raw != "" {
		var err error
		if number, err = strconv.Atoi(raw); err != nil || number < 1 || number > 100_000 {
			invalid(w, r, "page", "Page must be 1 to 100000.")
			return
		}
	}
	q := a.d.Auth.Queries()
	var search *string
	if s := strings.TrimSpace(r.URL.Query().Get("q")); s != "" {
		s = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
		search = &s
	}
	rows, err := q.ListBmcCredentials(r.Context(), store.ListBmcCredentialsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID,
		Status: ptrIf(status), Q: search, AfterKey: key, AfterID: after, PageLimit: limit + 1, Skip: int32(number-1) * limit})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	counts, err := q.CountBmcCredentials(r.Context(), store.CountBmcCredentialsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	total, err := q.CountListedBmcCredentials(r.Context(), store.CountListedBmcCredentialsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID,
		Status: ptrIf(status), Q: search})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		page[credentialDTO]
		Total  int32            `json:"total"`
		Counts map[string]int32 `json:"counts"`
	}{page[credentialDTO]{Items: []credentialDTO{}}, total, map[string]int32{vault.StatusAvailable: 0, vault.StatusInUse: 0, vault.StatusRetired: 0}}
	for _, c := range counts {
		out.Counts[c.Status] = c.N
	}
	for i, c := range rows {
		if int32(i) == limit {
			cur := encodeCursor(strings.ToLower(rows[i-1].Label), rows[i-1].SecretID)
			out.NextCursor = &cur
			break
		}
		out.Items = append(out.Items, toCredentialDTO(store.CredentialViewRow(c)))
	}
	writeJSON(w, http.StatusOK, out)
}

type secretRequest struct {
	Host       string              `json:"host"`
	Port       *int32              `json:"port"`
	TLS        *bmcTLSInput        `json:"tls"`
	Credential *bmcCredentialInput `json:"credential"`
}

type createCredentialRequest struct {
	SiteID string `json:"site_id"`
	secretRequest
}

func (a *api) createCredential(w http.ResponseWriter, r *http.Request) {
	var req createCredentialRequest
	if !decode(w, r, &req) {
		return
	}
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermCredentialsManage)
	if sc.Empty() {
		a.deny(w, r, auth.PermCredentialsManage, nil)
		return
	}
	var site uuid.UUID // unset: it follows from the address
	if req.SiteID != "" {
		var err error
		if site, err = uuid.Parse(req.SiteID); err != nil {
			invalid(w, r, "site_id", "Unknown site.")
			return
		}
		if !a.needCredManage(w, r, site) {
			return
		}
	}
	if req.Credential == nil || req.Credential.Label == nil {
		invalid(w, r, "credential.label", "Enter a label for this credential.")
		return
	}
	in, te := parseCredential(req.Host, req.Port, req.TLS, req.Credential)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	defer clear(in.password)
	var out store.CredentialViewRow
	err := a.inVaultTx(r, func(q *store.Queries, u *vaultUndo) error {
		ctx := r.Context()
		if site == uuid.Nil {
			var err error
			if site, err = siteOfAddress(r, q, sc, in.target.host, in.target.port); err != nil {
				return err
			}
		}
		if _, err := q.GetSite(ctx, site); err != nil {
			return err
		}
		if err := checkScope(r, q, site, in.target.host, in.target.port); err != nil {
			return err
		}
		id := uuid.New()
		sealed, err := a.seal(id, site, 1, in.label, in.target, in.username, in.password)
		if err != nil {
			return err
		}
		if _, err := q.InsertBmcCredential(ctx, credentialRow(id, in.label, site, nil, in.username, in.target, p.UserID)); err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.credential.created", "bmc_credential", id, &site,
			map[string]any{"label": in.label, "username": in.username, "host": in.target.host.String(), "port": in.target.port}); err != nil {
			return err
		}
		if out, err = q.CredentialView(ctx, id); err != nil {
			return err
		}
		u.add(func(ctx context.Context) error { _, err := a.d.Vault.Retire(ctx, id, nil); return err })
		_, err = a.d.Vault.Create(ctx, sealed, &p.UserID)
		return a.vaultErr(err)
	})
	a.finishBMC(w, r, err, http.StatusCreated, func() any { return toCredentialDTO(out) })
}

// siteOfAddress finds the site whose approved network contains an address,
// the narrowest network first, among the sites in sc (ADR-0018, decision 3).
func siteOfAddress(r *http.Request, q *store.Queries, sc auth.Scope, host netip.Addr, port int32) (uuid.UUID, error) {
	rows, err := q.ListManagementCidrs(r.Context(), store.ListManagementCidrsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites)})
	if err != nil {
		return uuid.Nil, err
	}
	target := netip.AddrPortFrom(host, uint16(port))
	if errors.Is(redfish.ValidateTarget(target, redfish.StaticScope([]netip.Prefix{netip.PrefixFrom(host, host.BitLen())}, uint16(port))), redfish.ErrForbiddenAddress) {
		return uuid.Nil, invalidErr("forbidden_address", "This address class is never allowed for BMC traffic.", map[string]any{"field": "host"})
	}
	var site uuid.UUID
	bits, tie := -1, false
	for _, c := range rows {
		if redfish.ValidateTarget(target, redfish.StaticScope([]netip.Prefix{c.Cidr}, uint16(c.Port))) != nil {
			continue
		}
		switch b := c.Cidr.Bits(); {
		case b > bits:
			site, bits, tie = c.SiteID, b, false
		case b == bits && c.SiteID != site:
			tie = true
		}
	}
	if bits < 0 {
		return uuid.Nil, invalidErr("no_approved_network", "No approved management network contains this address and port.", map[string]any{"field": "host"})
	}
	if tie {
		return uuid.Nil, conflictErr("address_in_two_sites", "Two sites approve the same network for this address. Register the BMC from its device instead.", map[string]any{"field": "host"})
	}
	return site, nil
}

// changeCredential locks a credential, checks the caller's version, and runs
// fn; fn makes its vault call last.
func (a *api) changeCredential(w http.ResponseWriter, r *http.Request, id uuid.UUID, ver int32, fn func(q *store.Queries, c store.BmcCredential) error) {
	var out store.CredentialViewRow
	err := a.inVaultTx(r, func(q *store.Queries, _ *vaultUndo) error {
		c, err := q.LockBmcCredential(r.Context(), id)
		if err != nil {
			return err
		}
		if c.RowVersion != ver {
			return errStaleRow
		}
		if c.Status == vault.StatusRetired {
			return conflictErr("credential_not_available", "The credential is retired.", nil)
		}
		if err := fn(q, c); err != nil {
			return err
		}
		out, err = q.CredentialView(r.Context(), id)
		return err
	})
	a.finishBMC(w, r, err, http.StatusOK, func() any { return toCredentialDTO(out) })
}

func (a *api) renameCredential(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadCredential(w, r)
	if !ok {
		return
	}
	var req struct {
		RowVersion int32  `json:"row_version"`
		Label      string `json:"label"`
	}
	if !decode(w, r, &req) {
		return
	}
	label, te := validLabel(req.Label)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	_, p := authFrom(r.Context())
	a.changeCredential(w, r, cur.SecretID, req.RowVersion, func(q *store.Queries, c store.BmcCredential) error {
		if _, err := q.RenameBmcCredential(r.Context(), store.RenameBmcCredentialParams{SecretID: c.SecretID, Label: label}); err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.credential.renamed", "bmc_credential", c.SecretID, &c.SiteID, map[string]any{"from": c.Label, "to": label}); err != nil {
			return err
		}
		if !c.InVault {
			return nil
		}
		_, err := a.d.Vault.Rename(r.Context(), c.SecretID, label, &p.UserID)
		return a.vaultErr(err)
	})
}

// replaceCredential changes a credential no device uses yet. One in use is
// changed on its device, because its connection is tested again.
func (a *api) replaceCredential(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadCredential(w, r)
	if !ok {
		return
	}
	var req struct {
		RowVersion int32 `json:"row_version"`
		secretRequest
	}
	if !decode(w, r, &req) {
		return
	}
	in, te := parseCredential(req.Host, req.Port, req.TLS, req.Credential)
	if te != nil {
		writeTxErr(w, r, te)
		return
	}
	defer clear(in.password)
	a.changeCredential(w, r, cur.SecretID, req.RowVersion, func(q *store.Queries, c store.BmcCredential) error {
		if c.Status == vault.StatusInUse {
			return conflictErr("credential_in_use", "A device uses this credential. Rotate it on the device's BMC tab.", nil)
		}
		if err := checkScope(r, q, c.SiteID, in.target.host, in.target.port); err != nil {
			return err
		}
		send, err := a.replaceSecret(r, q, c, in.target, in.username, in.password)
		if err != nil {
			return err
		}
		return send()
	})
}

func (a *api) retireCredential(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadCredential(w, r)
	if !ok {
		return
	}
	var req struct {
		RowVersion int32 `json:"row_version"`
	}
	if !decode(w, r, &req) {
		return
	}
	_, p := authFrom(r.Context())
	a.changeCredential(w, r, cur.SecretID, req.RowVersion, func(q *store.Queries, c store.BmcCredential) error {
		if c.Status == vault.StatusInUse {
			return conflictErr("credential_in_use", "A device uses this credential. Remove the BMC from the device instead.", nil)
		}
		if err := q.SetBmcCredentialStatus(r.Context(), store.SetBmcCredentialStatusParams{SecretID: c.SecretID, Status: vault.StatusRetired}); err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.credential.retired", "bmc_credential", c.SecretID, &c.SiteID, map[string]any{"label": c.Label}); err != nil {
			return err
		}
		_, err := a.d.Vault.Retire(r.Context(), c.SecretID, &p.UserID)
		return a.vaultErr(err)
	})
}

type accessDTO struct {
	ID       int64     `json:"id"`
	At       time.Time `json:"at"`
	Caller   string    `json:"caller"`
	Action   string    `json:"action"`
	Result   string    `json:"result"`
	Purpose  *string   `json:"purpose"`
	Version  *int32    `json:"version"`
	DeviceID *string   `json:"device_id"`
	ActorID  *string   `json:"actor_id"`
}

func (a *api) credentialAccess(w http.ResponseWriter, r *http.Request) {
	c, ok := a.loadCredential(w, r)
	if !ok {
		return
	}
	before, ok := numericCursor(w, r)
	if !ok {
		return
	}
	limit := int(pageLimit(r))
	rows, err := a.d.Vault.Access(r.Context(), c.SecretID, before, limit+1)
	if err != nil {
		a.finishBMC(w, r, a.vaultErr(err), http.StatusOK, nil)
		return
	}
	out := page[accessDTO]{Items: []accessDTO{}}
	for i, e := range rows {
		if i == limit {
			next := itoa64(rows[i-1].ID)
			out.NextCursor = &next
			break
		}
		out.Items = append(out.Items, accessDTO{ID: e.ID, At: e.At, Caller: e.Caller, Action: e.Action, Result: e.Result, Purpose: e.Purpose,
			Version: e.Version, DeviceID: idStr(e.DeviceID), ActorID: idStr(e.Actor)})
	}
	writeJSON(w, http.StatusOK, out)
}

// ---- State of the vault -------------------------------------------------------------

type vaultDTO struct {
	Available       bool       `json:"available"`
	CheckedAt       *time.Time `json:"checked_at"`
	Differences     int32      `json:"differences"`
	RefusedLastHour int32      `json:"refused_last_hour"`
	CertExpiresAt   *time.Time `json:"cert_expires_at"`
	LastBackupAt    *time.Time `json:"last_backup_at"`
	BackupFailed    bool       `json:"backup_failed"`
}

func (a *api) getVault(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	if p.ScopeFor(auth.PermCredentialsManage).Empty() {
		a.deny(w, r, auth.PermCredentialsManage, nil)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	st, verr := a.d.Vault.Status(ctx)
	out := vaultDTO{Available: verr == nil}
	s, err := a.d.Auth.Queries().GetVaultStatus(r.Context())
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		a.internal(w, r, err)
		return
	}
	if err == nil {
		out.CheckedAt, out.Differences, out.RefusedLastHour = s.LastOkAt, s.Differences, s.RefusedLastHour
		out.CertExpiresAt, out.LastBackupAt, out.BackupFailed = s.CertExpiresAt, s.LastBackupAt, s.BackupFailed
	}
	if verr == nil {
		out.RefusedLastHour, out.CertExpiresAt, out.LastBackupAt, out.BackupFailed = int32(st.RefusedLastHour), st.CertExpiresAt, st.LastBackupAt, st.BackupFailed
	}
	writeJSON(w, http.StatusOK, out)
}
