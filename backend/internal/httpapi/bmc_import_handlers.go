package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/bmc"
	"invenio/backend/internal/redfish"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
)

// Bulk BMC CSV import (ADR-0007 rule 9). The file is read into memory only,
// each accepted password is sealed at once and staged in the credential
// vault, and the staging rows keep only its id. Commit activates the staged
// credentials of accepted rows; cancel deletes them, and the vault drops what
// is left after an hour.

const (
	maxBMCImportBytes = 10 << 20
	maxBMCImportRows  = 5000
	maxBMCFieldBytes  = 70 << 10 // CA bundle plus small form fields
)

type bmcImportRowDTO struct {
	RowNo       int32   `json:"row_no"`
	AssetTag    *string `json:"asset_tag"`
	Hostname    *string `json:"hostname"`
	BMCIP       *string `json:"bmc_ip"`
	BMCPort     *int32  `json:"bmc_port"`
	Username    *string `json:"username"`
	DeviceID    *string `json:"device_id"`
	EndpointID  *string `json:"endpoint_id"`
	Outcome     string  `json:"outcome"`
	MessageCode *string `json:"message_code"`
}

type bmcImportBatchDTO struct {
	BatchID   string            `json:"batch_id"`
	SiteID    string            `json:"site_id"`
	Status    string            `json:"status"`
	TLSMode   string            `json:"tls_mode"`
	ExpiresAt time.Time         `json:"expires_at"`
	Counts    map[string]int    `json:"counts"`
	Rows      []bmcImportRowDTO `json:"rows"`
}

func (a *api) importView(r *http.Request, q *store.Queries, b store.BmcImportBatch) (bmcImportBatchDTO, error) {
	rows, err := q.ListBmcImportRows(r.Context(), b.ID)
	if err != nil {
		return bmcImportBatchDTO{}, err
	}
	out := bmcImportBatchDTO{BatchID: b.ID.String(), SiteID: b.SiteID.String(), Status: b.Status, TLSMode: b.TlsMode, ExpiresAt: b.ExpiresAt,
		Counts: map[string]int{}, Rows: make([]bmcImportRowDTO, 0, len(rows))}
	for _, row := range rows {
		d := bmcImportRowDTO{RowNo: row.RowNo, AssetTag: row.AssetTag, Hostname: row.Hostname, BMCPort: row.BmcPort, Username: row.Username,
			DeviceID: idStr(row.DeviceID), EndpointID: idStr(row.EndpointID), Outcome: row.Outcome, MessageCode: row.MessageCode}
		if row.BmcIp != nil {
			s := row.BmcIp.String()
			d.BMCIP = &s
		}
		out.Counts[row.Outcome]++
		out.Rows = append(out.Rows, d)
	}
	return out, nil
}

// SweepExpiredBMCImports expires preview batches past their deadline. The
// vault drops their staged credentials by itself. The API process runs it every minute and
// before touching a batch.
func SweepExpiredBMCImports(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	n := 0
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		ids, err := q.ExpiredBmcImportBatches(ctx)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := q.FinishBmcImportBatch(ctx, store.FinishBmcImportBatchParams{ID: id, Status: "expired"}); err != nil {
				return err
			}
			n++
		}
		return nil
	})
	return n, err
}

// RunBMCImportSweeper calls SweepExpiredBMCImports every interval until ctx ends.
func RunBMCImportSweeper(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if n, err := SweepExpiredBMCImports(ctx, pool); err != nil && ctx.Err() == nil {
				log.Warn("bmc import sweep failed")
			} else if n > 0 {
				log.Info("bmc import batches expired", slog.Int("count", n))
			}
		}
	}
}

// ---- Upload and preview ---------------------------------------------------------

type importForm struct {
	site    uuid.UUID
	tlsMode string
	caPEM   *string
	file    []byte
}

// readImportForm reads the multipart body in memory only (never temp
// files). Form fields must precede the file so permission is checked before
// the file is read.
func (a *api) readImportForm(w http.ResponseWriter, r *http.Request) (*importForm, bool) {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "multipart/form-data" {
		WriteError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send the file as multipart/form-data.", nil)
		return nil, false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBMCImportBytes+maxBMCFieldBytes+(64<<10))
	mr, err := r.MultipartReader()
	if err != nil {
		invalid(w, r, "file", "The upload could not be read.")
		return nil, false
	}
	tooLarge := func() (*importForm, bool) {
		WriteError(w, r, http.StatusRequestEntityTooLarge, "body_too_large", "The file is larger than 10 MB.", nil)
		return nil, false
	}
	f := &importForm{}
	var siteSeen bool
	seen := map[string]bool{}
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return tooLarge()
		}
		if err != nil {
			invalid(w, r, "file", "The upload could not be read.")
			return nil, false
		}
		name := part.FormName()
		// The permission check runs when the file arrives, against the site
		// named before it; nothing after the file may change that.
		if f.file != nil {
			invalid(w, r, name, "Send the file as the last field.")
			return nil, false
		}
		if seen[name] {
			invalid(w, r, name, "Send each field once.")
			return nil, false
		}
		seen[name] = true
		if name == "file" {
			if !siteSeen || f.tlsMode == "" {
				invalid(w, r, "file", "Send site_id and tls_mode before the file.")
				return nil, false
			}
			if !a.needCredManage(w, r, f.site) {
				return nil, false
			}
			b, err := io.ReadAll(io.LimitReader(part, maxBMCImportBytes+1))
			if err != nil {
				clear(b)
				if errors.As(err, &mbe) {
					return tooLarge()
				}
				invalid(w, r, "file", "The upload could not be read.")
				return nil, false
			}
			if len(b) > maxBMCImportBytes {
				clear(b)
				return tooLarge()
			}
			f.file = b
			continue
		}
		v, err := io.ReadAll(io.LimitReader(part, maxBMCFieldBytes+1))
		if err != nil || len(v) > maxBMCFieldBytes {
			invalid(w, r, name, "The field is too large.")
			return nil, false
		}
		switch name {
		case "site_id":
			if f.site, err = uuid.Parse(strings.TrimSpace(string(v))); err != nil {
				invalid(w, r, "site_id", "Must be a UUID.")
				return nil, false
			}
			siteSeen = true
		case "tls_mode":
			f.tlsMode = strings.TrimSpace(string(v))
		case "ca_pem":
			if s := string(v); strings.TrimSpace(s) != "" {
				f.caPEM = &s
			}
		default:
			invalid(w, r, name, "Unknown field.")
			return nil, false
		}
	}
	if f.file == nil {
		invalid(w, r, "file", "Choose a CSV file.")
		return nil, false
	}
	return f, true
}

func (a *api) createBmcImport(w http.ResponseWriter, r *http.Request) {
	f, ok := a.readImportForm(w, r)
	if !ok {
		return
	}
	defer clear(f.file)
	switch f.tlsMode {
	case redfish.TrustCA:
		if f.caPEM == nil {
			writeTxErr(w, r, invalidTLS("Provide the CA bundle in PEM form."))
			return
		}
		if _, err := bmc.ParseCAPEM(*f.caPEM); err != nil {
			writeTxErr(w, r, invalidTLS("The CA bundle has no valid certificate."))
			return
		}
	case redfish.TrustPin:
		if f.caPEM != nil {
			writeTxErr(w, r, invalidTLS("A pin import cannot carry a CA bundle."))
			return
		}
	default:
		writeTxErr(w, r, invalidTLS("TLS mode must be ca or pin."))
		return
	}
	_, p := authFrom(r.Context())
	var out bmcImportBatchDTO
	err := a.inVaultTx(r, func(q *store.Queries, u *vaultUndo) error {
		site, err := q.GetSite(r.Context(), f.site)
		if err != nil {
			return err
		}
		b, err := q.CreateBmcImportBatch(r.Context(), store.CreateBmcImportBatchParams{SiteID: site.ID, TlsMode: f.tlsMode, TlsCaPem: f.caPEM, CreatedBy: &p.UserID})
		if err != nil {
			return err
		}
		pv := &previewer{a: a, r: r, q: q, batch: b, siteCode: site.Code, seen: map[string]int{}}
		for row, perr := range bmc.ParseCSV(bytes.NewReader(f.file), maxBMCImportRows) {
			switch {
			case errors.Is(perr, bmc.ErrTooManyRows):
				return invalidErr("too_many_rows", "At most "+strconv.Itoa(maxBMCImportRows)+" rows per import.", map[string]any{"field": "file"})
			case errors.Is(perr, bmc.ErrInvalidHeader):
				return invalidErr("invalid_header", "The first line must name the columns asset_tag, site_code, rack_code, hostname, bmc_ip, bmc_port, username, password (and optionally pin_sha256).", map[string]any{"field": "file"})
			case errors.Is(perr, bmc.ErrRowFields):
				if err := pv.insert(row.No, row, "invalid", "bad_columns", nil, nil, nil, nil); err != nil {
					return err
				}
				continue
			case perr != nil:
				return invalidErr("invalid_csv", "The file is not valid CSV.", map[string]any{"field": "file"})
			}
			err := pv.row(row)
			clear(row.Password)
			if err != nil {
				return err
			}
		}
		if err := a.recordAudit(r, q, "bmc.import.previewed", "bmc_import_batch", b.ID, &site.ID, map[string]any{"rows": pv.n, "tls_mode": f.tlsMode}); err != nil {
			return err
		}
		if out, err = a.importView(r, q, b); err != nil {
			return err
		}
		ids := make([]uuid.UUID, len(pv.creds))
		for i, c := range pv.creds {
			ids[i] = c.ID
		}
		u.add(func(ctx context.Context) error { return a.d.Vault.Discard(ctx, ids) })
		return a.vaultErr(a.d.Vault.Stage(r.Context(), pv.creds))
	})
	a.finishBMC(w, r, err, http.StatusCreated, func() any { return out })
}

type previewer struct {
	a        *api
	r        *http.Request
	q        *store.Queries
	batch    store.BmcImportBatch
	siteCode string
	seen     map[string]int
	n        int
	creds    []vault.Credential
}

func opt(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func (p *previewer) insert(no int, row bmc.Row, outcome, code string, ip *netip.Addr, port *int32, dev *uuid.UUID, secret *uuid.UUID) error {
	p.n++
	var pin []byte
	if outcome == "accepted" && row.PinSHA256 != "" {
		if v, err := bmc.ParsePin(row.PinSHA256); err == nil {
			pin = v[:]
		}
	}
	return p.q.InsertBmcImportRow(p.r.Context(), store.InsertBmcImportRowParams{BatchID: p.batch.ID, RowNo: int32(no),
		AssetTag: opt(truncate(row.AssetTag, 64)), Hostname: opt(truncate(row.Hostname, 200)), BmcIp: ip, BmcPort: port,
		Username: opt(truncate(row.Username, 128)), TlsPinSha256: pin, SecretID: secret, DeviceID: dev, Outcome: outcome, MessageCode: opt(code)})
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	r := []rune(s)
	for len(string(r)) > n {
		r = r[:len(r)-1]
	}
	return string(r)
}

// device resolves the row to one device of the batch's site. Asset tag and
// hostname must agree when both are given.
func (p *previewer) device(row bmc.Row) (*uuid.UUID, string, string) {
	ctx := p.r.Context()
	if row.AssetTag == "" && row.Hostname == "" {
		return nil, "invalid", "device_required"
	}
	var byTag, byName []store.SiteDevicesByAssetTagRow
	if row.AssetTag != "" {
		byTag, _ = p.q.SiteDevicesByAssetTag(ctx, store.SiteDevicesByAssetTagParams{SiteID: p.batch.SiteID, AssetTag: row.AssetTag})
	}
	if row.Hostname != "" {
		rows, _ := p.q.SiteDevicesByName(ctx, store.SiteDevicesByNameParams{SiteID: p.batch.SiteID, Name: row.Hostname})
		for _, d := range rows {
			byName = append(byName, store.SiteDevicesByAssetTagRow(d))
		}
	}
	if len(byTag) > 1 || len(byName) > 1 {
		return nil, "invalid", "ambiguous_device"
	}
	switch {
	case len(byTag) == 1 && len(byName) == 1:
		if byTag[0].ID != byName[0].ID {
			return nil, "identity_mismatch", "tag_hostname_differ"
		}
		return &byTag[0].ID, "", ""
	case len(byTag) == 1 && row.Hostname == "":
		return &byTag[0].ID, "", ""
	case len(byName) == 1 && row.AssetTag == "":
		return &byName[0].ID, "", ""
	case len(byTag) == 1 || len(byName) == 1:
		return nil, "identity_mismatch", "tag_hostname_differ"
	default:
		return nil, "invalid", "device_not_found"
	}
}

func (p *previewer) row(row bmc.Row) error {
	ctx := p.r.Context()
	reject := func(outcome, code string, ip *netip.Addr, port *int32, dev *uuid.UUID) error {
		return p.insert(row.No, row, outcome, code, ip, port, dev, nil)
	}
	if !strings.EqualFold(row.SiteCode, p.siteCode) {
		return reject("invalid", "site_mismatch", nil, nil, nil)
	}
	host, err := bmc.ParseHost(row.BMCIP)
	if err != nil {
		return reject("invalid", "invalid_host", nil, nil, nil)
	}
	port := int32(443)
	if row.BMCPort != "" {
		v, err := strconv.Atoi(row.BMCPort)
		if err != nil || v < 1 || v > 65535 {
			return reject("invalid", "invalid_port", &host, nil, nil)
		}
		port = int32(v)
	}
	if _, te := validUsername(row.Username); te != nil {
		return reject("invalid", "invalid_username", &host, &port, nil)
	}
	dev, outcome, code := p.device(row)
	if dev == nil {
		return reject(outcome, code, &host, &port, nil)
	}
	if err := checkScope(p.r, p.q, p.batch.SiteID, host, port); err != nil {
		var te *txError
		if errors.As(err, &te) {
			return reject("invalid", te.code, &host, &port, dev)
		}
		return err
	}
	if e, err := p.q.GetBmcEndpointByDevice(ctx, *dev); err == nil {
		if e.Host == host && e.Port == port {
			return reject("already_imported", "", &host, &port, dev)
		}
		return reject("invalid", "endpoint_exists", &host, &port, dev)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if _, err := p.q.GetBmcEndpointByHostPort(ctx, store.GetBmcEndpointByHostPortParams{Host: host, Port: port}); err == nil {
		return reject("invalid", "host_port_in_use", &host, &port, dev)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	switch p.batch.TlsMode {
	case redfish.TrustPin:
		if row.PinSHA256 == "" {
			return reject("invalid", "pin_required", &host, &port, dev)
		}
		if _, err := bmc.ParsePin(row.PinSHA256); err != nil {
			return reject("invalid", "invalid_pin", &host, &port, dev)
		}
	case redfish.TrustCA:
		if row.PinSHA256 != "" {
			return reject("invalid", "pin_not_allowed", &host, &port, dev)
		}
	}
	dup := false
	for _, k := range []string{"addr:" + netip.AddrPortFrom(host, uint16(port)).String(), "dev:" + dev.String()} {
		if _, ok := p.seen[k]; ok {
			dup = true
		} else {
			p.seen[k] = row.No
		}
	}
	if dup {
		return reject("invalid", "duplicate_in_file", &host, &port, dev)
	}
	if len(row.Password) == 0 {
		return reject("credential_required", "", &host, &port, dev)
	}
	if len(row.Password) > 256 {
		return reject("invalid", "password_too_long", &host, &port, dev)
	}
	secret := uuid.New()
	target := bmcTarget{host: host, port: port, tls: tlsSettings{mode: p.batch.TlsMode, caPEM: p.batch.TlsCaPem}}
	if pin, err := bmc.ParsePin(row.PinSHA256); err == nil {
		target.tls.pin = pin[:]
	}
	username, _ := validUsername(row.Username)
	sealed, err := vault.SealPassword(p.a.d.VaultKey, secret, 1, target.vault(), username, row.Password)
	if err != nil {
		return err
	}
	p.creds = append(p.creds, vault.Credential{ID: secret, SiteID: p.batch.SiteID, Username: username, Version: 1, Target: target.vault(), Sealed: sealed})
	row.Username = username
	return p.insert(row.No, row, "accepted", "", &host, &port, dev, &secret)
}

// ---- Batch lifecycle ----------------------------------------------------------

// openBatch sweeps expired batches, then loads the batch and checks scope.
func (a *api) openBatch(w http.ResponseWriter, r *http.Request) (store.BmcImportBatch, bool) {
	id, ok := parseID(w, r, "importID")
	if !ok {
		return store.BmcImportBatch{}, false
	}
	if _, err := SweepExpiredBMCImports(r.Context(), a.d.Pool); err != nil {
		a.internal(w, r, err)
		return store.BmcImportBatch{}, false
	}
	b, err := a.d.Auth.Queries().GetBmcImportBatch(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return b, false
	}
	if err != nil {
		a.internal(w, r, err)
		return b, false
	}
	return b, a.needCredManage(w, r, b.SiteID)
}

func batchState(b store.BmcImportBatch) *txError {
	switch b.Status {
	case "preview":
		return nil
	case "expired":
		return conflictErr("import_expired", "This preview expired after one hour. Upload the file again.", nil)
	default:
		return conflictErr("import_not_open", "This import was already committed or canceled.", map[string]any{"status": b.Status})
	}
}

func (a *api) getBmcImport(w http.ResponseWriter, r *http.Request) {
	b, ok := a.openBatch(w, r)
	if !ok {
		return
	}
	out, err := a.importView(r, a.d.Auth.Queries(), b)
	a.finish(w, r, err, http.StatusOK, func() any { return out })
}

func (a *api) cancelBmcImport(w http.ResponseWriter, r *http.Request) {
	b, ok := a.openBatch(w, r)
	if !ok {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.LockBmcImportBatch(r.Context(), b.ID)
		if err != nil {
			return err
		}
		if te := batchState(cur); te != nil {
			return te
		}
		if err := q.FinishBmcImportBatch(r.Context(), store.FinishBmcImportBatchParams{ID: cur.ID, Status: "canceled"}); err != nil {
			return err
		}
		return a.recordAudit(r, q, "bmc.import.canceled", "bmc_import_batch", cur.ID, &cur.SiteID, nil)
	})
	if err != nil {
		a.finishBMC(w, r, err, http.StatusNoContent, nil)
		return
	}
	a.discardStaged(r, b.ID)
	w.WriteHeader(http.StatusNoContent)
}

// discardStaged deletes what a finished batch left in the vault. If the
// vault does not answer, it drops them itself when the hour is over.
func (a *api) discardStaged(r *http.Request, batch uuid.UUID) {
	refs, err := a.d.Auth.Queries().StagedSecretsOfBatch(r.Context(), batch)
	if err != nil {
		return
	}
	ids := make([]uuid.UUID, 0, len(refs))
	for _, id := range refs {
		if id != nil {
			ids = append(ids, *id)
		}
	}
	if err := a.d.Vault.Discard(r.Context(), ids); err != nil {
		a.d.Log.Warn("staged credentials were not discarded; the vault drops them within the hour", slog.String("batch_id", batch.String()))
	}
}

// importConflict maps a constraint hit during commit to a row message.
func importConflict(err error) string {
	state, name := pgViolation(err)
	for _, c := range bmcConflicts {
		if c.state == state && c.constraint == name {
			return c.code
		}
	}
	return ""
}

func (a *api) commitBmcImport(w http.ResponseWriter, r *http.Request) {
	b, ok := a.openBatch(w, r)
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	var out bmcImportBatchDTO
	var acts []vault.Activation
	err := a.inVaultTxRaw(r, func(tx pgx.Tx, u *vaultUndo) error {
		ctx := r.Context()
		q := store.New(tx)
		cur, err := q.LockBmcImportBatch(ctx, b.ID)
		if err != nil {
			return err
		}
		if te := batchState(cur); te != nil {
			return te
		}
		rows, err := q.ListBmcImportRows(ctx, cur.ID)
		if err != nil {
			return err
		}
		committed := 0
		for _, row := range rows {
			if row.Outcome != "accepted" || row.SecretID == nil || row.DeviceID == nil || row.BmcIp == nil || row.BmcPort == nil {
				continue
			}
			code, ep, label, err := a.commitRow(r, tx, cur, row, p.UserID)
			if err != nil {
				return err
			}
			res := store.SetBmcImportRowResultParams{BatchID: cur.ID, RowNo: row.RowNo, Outcome: "committed", EndpointID: ep}
			if code != "" {
				res.Outcome, res.MessageCode = "invalid", &code
			} else {
				committed++
				acts = append(acts, vault.Activation{ID: *row.SecretID, Label: label, DeviceID: *row.DeviceID})
			}
			if err := q.SetBmcImportRowResult(ctx, res); err != nil {
				return err
			}
		}
		if err := q.FinishBmcImportBatch(ctx, store.FinishBmcImportBatchParams{ID: cur.ID, Status: "committed"}); err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "bmc.import.committed", "bmc_import_batch", cur.ID, &cur.SiteID, map[string]any{"endpoints_created": committed}); err != nil {
			return err
		}
		cur.Status = "committed"
		if out, err = a.importView(r, q, cur); err != nil {
			return err
		}
		u.add(func(ctx context.Context) error {
			for _, x := range acts {
				if err := a.forget(ctx, x.ID, x.DeviceID); err != nil {
					return err
				}
			}
			return nil
		})
		err = a.d.Vault.Activate(ctx, acts, &p.UserID)
		if errors.Is(err, vault.ErrNotFound) || errors.Is(err, vault.ErrNotActive) {
			return conflictErr("import_expired", "This preview expired after one hour. Upload the file again.", nil)
		}
		return a.vaultErr(err)
	})
	if err == nil {
		a.discardStaged(r, b.ID)
	}
	a.finishBMC(w, r, err, http.StatusOK, func() any { return out })
}

// commitRow creates one endpoint inside a savepoint. A row that no longer
// fits (scope removed, device archived, address taken since preview)
// returns a message code and leaves the other rows alone.
func (a *api) commitRow(r *http.Request, tx pgx.Tx, b store.BmcImportBatch, row store.BmcImportRow, user uuid.UUID) (code string, endpoint *uuid.UUID, label string, err error) {
	ctx := r.Context()
	sp, err := tx.Begin(ctx)
	if err != nil {
		return "", nil, "", err
	}
	q := store.New(sp)
	code, id, err := func() (string, *uuid.UUID, error) {
		d, err := q.GetDeviceShared(ctx, *row.DeviceID)
		if err != nil {
			return "", nil, err
		}
		if d.ArchivedAt != nil || d.SiteID != b.SiteID {
			return "device_archived", nil, nil
		}
		if err := checkScope(r, q, b.SiteID, *row.BmcIp, *row.BmcPort); err != nil {
			var te *txError
			if errors.As(err, &te) {
				return te.code, nil, nil
			}
			return "", nil, err
		}
		target := bmcTarget{host: *row.BmcIp, port: *row.BmcPort, tls: tlsSettings{mode: b.TlsMode, caPEM: b.TlsCaPem, pin: row.TlsPinSha256}}
		if label, err = a.defaultLabel(r, q, d.Name, *row.SecretID); err != nil {
			return "", nil, err
		}
		if _, err := q.InsertBmcCredential(ctx, credentialRow(*row.SecretID, label, d.SiteID, &d.ID, deref(row.Username), target, user)); err != nil {
			return "", nil, err
		}
		e, err := q.InsertBmcEndpoint(ctx, endpointRow(d.ID, d.SiteID, *row.SecretID, target, user))
		if err != nil {
			return "", nil, err
		}
		if _, _, err := a.enqueueTest(r, q, e, false); err != nil {
			return "", nil, err
		}
		if err := a.recordAudit(r, q, "bmc.endpoint.created", "bmc_endpoint", e.ID, &b.SiteID, map[string]any{"device_id": d.ID.String(),
			"host": e.Host.String(), "port": e.Port, "tls_mode": e.TlsMode, "username": deref(row.Username), "credential_version": 1, "import_batch_id": b.ID.String()}); err != nil {
			return "", nil, err
		}
		return "", &e.ID, nil
	}()
	if err != nil {
		if c := importConflict(err); c != "" {
			_ = sp.Rollback(ctx)
			return c, nil, "", nil
		}
		_ = sp.Rollback(ctx)
		return "", nil, "", err
	}
	if code != "" {
		_ = sp.Rollback(ctx)
		return code, nil, "", nil
	}
	return "", id, label, sp.Commit(ctx)
}
