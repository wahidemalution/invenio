//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
)

const importHeader = "asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password,pin_sha256\n"

func (c *client) doImport(fields map[string]string, csv string) resp {
	c.e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	fw, _ := mw.CreateFormFile("file", "bmc.csv")
	_, _ = io.WriteString(fw, csv)
	_ = mw.Close()
	req, _ := http.NewRequest("POST", c.e.srv.URL+"/api/v1/bmc/imports", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Origin", c.origin)
	req.AddCookie(&http.Cookie{Name: SessionCookie, Value: c.cookie})
	req.Header.Set(CSRFHeader, c.csrf)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, raw: string(raw)}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

type importLab struct {
	bmcLab
	code string
}

// importLab creates a site with three tagged devices: ASSET-001..003 named
// server-01..03.
func (e *env) importLab(admin *client, code string) importLab {
	l := e.bmcLab(admin, code)
	for i, n := range []string{"01", "02", "03"} {
		r := admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": l.server, "name": "server-" + n, "asset_tag": code + "-ASSET-00" + string(rune('1'+i))})
		expect(e.t, r, 201, "")
	}
	return importLab{bmcLab: l, code: code}
}

func (l importLab) row(asset, host, ip, pw string) string {
	return l.code + "-" + asset + "," + l.code + ",a01," + host + "," + ip + ",443,dcim-monitor," + pw + "," + testPin + "\n"
}

func rowsOf(t *testing.T, r resp) []map[string]any {
	t.Helper()
	items, ok := r.body["rows"].([]any)
	if !ok {
		t.Fatalf("no rows: %s", r.raw)
	}
	out := make([]map[string]any, len(items))
	for i, it := range items {
		out[i] = it.(map[string]any)
	}
	return out
}

func outcomes(t *testing.T, r resp) []string {
	t.Helper()
	var s []string
	for _, row := range rowsOf(t, r) {
		o := row["outcome"].(string)
		if m, ok := row["message_code"].(string); ok && m != "" {
			o += ":" + m
		}
		s = append(s, o)
	}
	return s
}

func eq(a, b []string) bool { return strings.Join(a, "|") == strings.Join(b, "|") }

func TestPreviewOutcomesAndNoSecretReturned(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.importLab(admin, "IMP1")
	const pw = "FAKE_PASSWORD_import_probe"
	csv := importHeader +
		l.row("ASSET-001", "server-01", "192.0.2.11", pw+"1") +
		l.row("ASSET-002", "server-03", "192.0.2.12", pw+"2") + // tag and hostname disagree
		l.row("ASSET-003", "server-03", "192.0.2.13", "") + // no password
		l.row("ASSET-009", "server-09", "192.0.2.14", pw+"4") + // unknown device
		l.row("ASSET-003", "server-03", "192.0.2.11", pw+"5") + // IP already used by row 1
		l.row("ASSET-003", "server-03", "198.51.100.7", pw+"6") // out of scope
	r := admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, csv)
	expect(t, r, 201, "")
	want := []string{"accepted", "identity_mismatch:tag_hostname_differ", "credential_required", "invalid:device_not_found", "invalid:duplicate_in_file", "invalid:out_of_scope"}
	if got := outcomes(t, r); !eq(got, want) {
		t.Fatalf("outcomes %v, want %v", got, want)
	}
	if strings.Contains(r.raw, pw) {
		t.Fatal("password returned in preview")
	}
	var dump string
	if err := e.admin.QueryRow(context.Background(), `SELECT coalesce(string_agg(t::text, E'\n'), '') FROM bmc_import_rows t`).Scan(&dump); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(dump, pw) || strings.Contains(e.logs.String(), pw) {
		t.Fatal("password stored in staging rows or logs")
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'staged'`); n != 1 {
		t.Fatalf("%d staged envelopes, want 1 (accepted rows only)", n)
	}
	if n := e.count(`SELECT count(*) FROM bmc_endpoints`); n != 0 {
		t.Fatal("preview created endpoints")
	}
}

func TestParseAndUploadLimits(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.importLab(admin, "IMP2")
	big := importHeader + strings.Repeat(l.row("ASSET-001", "server-01", "192.0.2.11", strings.Repeat("x", 200)), 50000)
	expect(t, admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, big), 413, "body_too_large")
	expect(t, admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, "asset_tag,password\n"), 422, "invalid_header")
	many := importHeader + strings.Repeat(l.row("ASSET-001", "server-01", "192.0.2.11", "p"), 5001)
	expect(t, admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, many), 422, "too_many_rows")
	expect(t, admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "ca"}, importHeader), 422, "invalid_tls")
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'staged'`); n != 0 {
		t.Fatal("rejected upload left staged envelopes")
	}
}

func TestPartialCommitAndReimportNoDuplicate(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.importLab(admin, "IMP3")
	csv := importHeader +
		l.row("ASSET-001", "server-01", "192.0.2.11", "FAKE_PASSWORD_1") +
		l.row("ASSET-002", "server-02", "192.0.2.12", "FAKE_PASSWORD_2") +
		l.row("ASSET-003", "server-03", "not-an-ip", "FAKE_PASSWORD_3")
	r := admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, csv)
	expect(t, r, 201, "")
	batch := str(t, r, "batch_id")
	c := admin.do("POST", "/bmc/imports/"+batch+"/commit", nil)
	expect(t, c, 200, "")
	if got := outcomes(t, c); !eq(got, []string{"committed", "committed", "invalid:invalid_host"}) {
		t.Fatalf("commit outcomes %v", got)
	}
	if n := e.count(`SELECT count(*) FROM bmc_endpoints WHERE archived_at IS NULL`); n != 2 {
		t.Fatalf("%d endpoints, want 2", n)
	}
	if n := e.count(`SELECT count(*) FROM bmc_jobs WHERE status = 'queued'`); n != 2 {
		t.Fatalf("%d queued tests, want 2", n)
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'in_use'`); n != 2 {
		t.Fatalf("%d active envelopes, want 2", n)
	}
	expect(t, admin.do("POST", "/bmc/imports/"+batch+"/commit", nil), 409, "import_not_open")

	// Review Focus 4: the same file again creates nothing new.
	r = admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, csv)
	expect(t, r, 201, "")
	if got := outcomes(t, r); !eq(got, []string{"already_imported", "already_imported", "invalid:invalid_host"}) {
		t.Fatalf("reimport outcomes %v", got)
	}
	c = admin.do("POST", "/bmc/imports/"+str(t, r, "batch_id")+"/commit", nil)
	expect(t, c, 200, "")
	if n := e.count(`SELECT count(*) FROM bmc_endpoints WHERE archived_at IS NULL`); n != 2 {
		t.Fatalf("reimport created endpoints: %d", n)
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'staged'`); n != 0 {
		t.Fatalf("%d staged envelopes left", n)
	}
	// A different IP for an enrolled device is not silently re-pointed.
	r = admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, importHeader+l.row("ASSET-001", "server-01", "192.0.2.31", "FAKE_PASSWORD_9"))
	if got := outcomes(t, r); !eq(got, []string{"invalid:endpoint_exists"}) {
		t.Fatalf("re-point outcomes %v", got)
	}
}

func TestCancelAndExpiryRevokeStaged(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.importLab(admin, "IMP4")
	csv := importHeader + l.row("ASSET-001", "server-01", "192.0.2.11", "FAKE_PASSWORD_1")
	r := admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, csv)
	expect(t, r, 201, "")
	b1 := str(t, r, "batch_id")
	expect(t, admin.do("DELETE", "/bmc/imports/"+b1, nil), 204, "")
	if n := e.vault.Count(`SELECT count(*) FROM credentials`); n != 0 {
		t.Fatalf("cancel: %d staged credentials left", n)
	}
	expect(t, admin.do("POST", "/bmc/imports/"+b1+"/commit", nil), 409, "import_not_open")

	r = admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, csv)
	b2 := str(t, r, "batch_id")
	if _, err := e.admin.Exec(context.Background(), `UPDATE bmc_import_batches SET expires_at = now() - interval '1 second' WHERE id = $1`, b2); err != nil {
		t.Fatal(err)
	}
	expect(t, admin.do("POST", "/bmc/imports/"+b2+"/commit", nil), 409, "import_expired")
	// The vault drops staged credentials by itself when their hour is over.
	expireStaged := func() {
		if _, err := e.vault.Owner.Exec(context.Background(), `UPDATE credentials SET expires_at = now() - interval '1 second' WHERE status = 'staged'`); err != nil {
			t.Fatal(err)
		}
		if err := e.vault.Discard(context.Background(), nil); err != nil {
			t.Fatal(err)
		}
	}
	expireStaged()
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'staged'`); n != 0 {
		t.Fatal("expired batch left staged envelopes")
	}
	// The background sweep handles batches nobody touches again.
	r = admin.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, csv)
	b3 := str(t, r, "batch_id")
	if _, err := e.admin.Exec(context.Background(), `UPDATE bmc_import_batches SET expires_at = now() - interval '1 second' WHERE id = $1`, b3); err != nil {
		t.Fatal(err)
	}
	if n, err := SweepExpiredBMCImports(context.Background(), e.api); err != nil || n != 1 {
		t.Fatalf("sweep: n=%d err=%v", n, err)
	}
	expireStaged()
	if n := e.count(`SELECT count(*) FROM bmc_import_batches WHERE status = 'expired'`); n != 2 {
		t.Fatalf("%d expired batches", n)
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'staged'`); n != 0 {
		t.Fatal("sweep left staged envelopes")
	}
}

func TestImportNeedsCredentialsManage(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.importLab(admin, "IMP5")
	reader := e.mkUser(admin, "inv.only", "inventory_admin", &l.site)
	expect(t, reader.doImport(map[string]string{"site_id": l.site, "tls_mode": "pin"}, importHeader), 403, "forbidden")
}

// doImportParts sends the multipart parts in the given order; name "file"
// carries the CSV.
func (c *client) doImportParts(parts [][2]string) resp {
	c.e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, p := range parts {
		if p[0] == "file" {
			fw, _ := mw.CreateFormFile("file", "bmc.csv")
			_, _ = io.WriteString(fw, p[1])
			continue
		}
		_ = mw.WriteField(p[0], p[1])
	}
	_ = mw.Close()
	req, _ := http.NewRequest("POST", c.e.srv.URL+"/api/v1/bmc/imports", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Origin", c.origin)
	req.AddCookie(&http.Cookie{Name: SessionCookie, Value: c.cookie})
	req.Header.Set(CSRFHeader, c.csrf)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, raw: string(raw)}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

// A site_id (or any field) after the file must not move the preview to a
// site the user was never checked for.
func TestImportFieldAfterFileRejected(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	b := e.importLab(admin, "IMPB")
	a := e.lab(admin, "IMPA")
	sec := e.mkUser(admin, "sec.a", "security_admin", &a.site)
	csv := importHeader + b.row("ASSET-001", "server-01", "192.0.2.31", "FAKE_PASSWORD_31")
	r := sec.doImportParts([][2]string{{"site_id", a.site}, {"tls_mode", "pin"}, {"file", csv}, {"site_id", b.site}})
	expect(t, r, 422, "validation_failed")
	if strings.Contains(r.raw, "server-01") || strings.Contains(r.raw, "endpoint_exists") {
		t.Fatalf("site B data leaked: %s", r.raw)
	}
	r = sec.doImportParts([][2]string{{"site_id", a.site}, {"site_id", b.site}, {"tls_mode", "pin"}, {"file", csv}})
	expect(t, r, 422, "validation_failed")
}
