package notify

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"invenio/backend/internal/redfish/testpki"
)

var jkt = time.FixedZone("WIB", 7*3600)

func TestFormatGroupsAndCaps(t *testing.T) {
	at := time.Date(2026, 12, 14, 6, 20, 0, 0, time.UTC)
	m := Format([]Item{
		{Kind: "opened", Severity: "critical", Title: "Critical component: db-01\nBcc: x@example.com", Site: "JKT1", At: at},
		{Kind: "opened", Severity: "warning", Title: "Backup overdue", At: at},
		{Kind: "resolved", Severity: "critical", Title: "BMC unreachable: app-01", Site: "JKT1", At: at},
	}, "https://dcim.example/", jkt)
	want := "[DCIM] 2 new alerts, 1 resolved alert\n\n" +
		"CRITICAL: Critical component: db-01 Bcc: x＠example.com (JKT1), 14/12/2026 13:20\n" +
		"WARNING: Backup overdue, 14/12/2026 13:20\n" +
		"RESOLVED: BMC unreachable: app-01 (JKT1), 14/12/2026 13:20\n\n" +
		"https://dcim.example/monitoring/alerts"
	if m.Text != want {
		t.Errorf("text:\n%s\nwant:\n%s", m.Text, want)
	}
	if strings.ContainsAny(m.Subject, "\r\n") {
		t.Errorf("subject has a line break: %q", m.Subject)
	}
	var many []Item
	for range 500 {
		many = append(many, Item{Kind: "opened", Severity: "warning", Title: strings.Repeat("x", 300), Site: strings.Repeat("s", 60), At: at})
	}
	m = Format(many, "https://dcim.example", jkt)
	if len([]rune(m.Text)) > 4096 || !strings.Contains(m.Text, "and 480 more") || !strings.Contains(m.Subject, "500 new alerts") {
		t.Errorf("capped message: %d characters, subject %q", len([]rune(m.Text)), m.Subject)
	}
}

func TestFormatPlurals(t *testing.T) {
	at := time.Date(2026, 12, 14, 6, 20, 0, 0, time.UTC)
	for _, c := range []struct {
		items   []Item
		subject string
	}{
		{[]Item{{Kind: "opened", Severity: "warning", Title: "a", At: at}}, "[DCIM] 1 new alert"},
		{[]Item{{Kind: "resolved", Severity: "warning", Title: "a", At: at}}, "[DCIM] 1 resolved alert"},
		{[]Item{{Kind: "resolved", Title: "a", At: at}, {Kind: "resolved", Title: "b", At: at}}, "[DCIM] 2 resolved alerts"},
		{[]Item{{Kind: "opened", Severity: "critical", Title: "a", At: at}, {Kind: "resolved", Title: "b", At: at}}, "[DCIM] 1 new alert, 1 resolved alert"},
	} {
		if m := Format(c.items, "", jkt); m.Subject != c.subject || !strings.HasPrefix(m.Text, c.subject+"\n\n") {
			t.Errorf("subject %q, want %q", m.Subject, c.subject)
		}
	}
	var many []Item
	for range maxLines + 1 {
		many = append(many, Item{Kind: "opened", Severity: "warning", Title: "a", At: at})
	}
	if m := Format(many, "", jkt); !strings.HasSuffix(m.Text, "\nand 1 more") {
		t.Errorf("one more: %q", m.Text)
	}
	m := Format([]Item{{Kind: "test", At: at}}, "https://dcim.example", jkt)
	if m.Subject != "[DCIM] Test message" || m.Text != "[DCIM] Test message: DCIM notification delivered successfully." {
		t.Errorf("test message %+v", m)
	}
}

// An alert stored before ADR-0015 is sent with its title in English; an
// unknown title and an Indonesian device name stay as they are.
func TestFormatLegacyTitles(t *testing.T) {
	at := time.Date(2026, 12, 14, 6, 20, 0, 0, time.UTC)
	m := Format([]Item{
		{Kind: "opened", Severity: "critical", Title: "Komponen kritis: server-gudang DIMM_A2", Site: "JKT1", At: at},
		{Kind: "opened", Severity: "warning", Title: "Backup terlambat", At: at},
		{Kind: "opened", Severity: "warning", Title: "Ruang disk database menipis", At: at},
		{Kind: "resolved", Severity: "critical", Title: "Judul buatan sendiri", At: at},
	}, "", jkt)
	want := "[DCIM] 3 new alerts, 1 resolved alert\n\n" +
		"CRITICAL: Critical component: server-gudang DIMM_A2 (JKT1), 14/12/2026 13:20\n" +
		"WARNING: Backup overdue, 14/12/2026 13:20\n" +
		"WARNING: Low disk space: database, 14/12/2026 13:20\n" +
		"RESOLVED: Judul buatan sendiri, 14/12/2026 13:20"
	if m.Text != want {
		t.Errorf("text:\n%s\nwant:\n%s", m.Text, want)
	}
}

func TestWebhook(t *testing.T) {
	var got map[string]string
	status := 200
	hits := 0
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		got = nil
		_ = json.NewDecoder(r.Body).Decode(&got)
		if status == 302 {
			w.Header().Set("Location", "/elsewhere")
		}
		w.WriteHeader(status)
	}))
	defer srv.Close()
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	ctx := context.Background()
	w, err := NewWebhook(srv.URL+"/bot-FAKE_TOKEN/send", "42", roots, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Send(ctx, Message{Text: "halo"}); err != nil {
		t.Fatal(err)
	}
	if got["text"] != "halo" || got["chat_id"] != "42" {
		t.Errorf("body = %v", got)
	}
	if strings.Contains(w.Target(), "FAKE_TOKEN") {
		t.Errorf("target leaks the token: %s", w.Target())
	}
	for _, c := range []struct {
		status int
		code   string
	}{{302, "http_302"}, {403, "http_403"}, {500, "http_500"}} {
		status, hits = c.status, 0
		if err := w.Send(ctx, Message{Text: "x"}); err == nil || err.Error() != c.code {
			t.Errorf("status %d: error = %v", c.status, err)
		}
		if hits != 1 {
			t.Errorf("status %d: %d requests, want 1 (no redirect, no retry)", c.status, hits)
		}
	}
	// A certificate the client does not trust is refused, not accepted.
	untrusted, _ := NewWebhook(srv.URL+"/bot-FAKE_TOKEN/send", "", x509.NewCertPool(), false)
	if err := untrusted.Send(ctx, Message{}); err == nil || err.Error() != "tls_failed" {
		t.Errorf("untrusted certificate: %v", err)
	}
	srv.Close()
	if err := w.Send(ctx, Message{}); err == nil || err.Error() != "unreachable" {
		t.Errorf("closed server: %v", err)
	}
	for _, bad := range []string{"", "http://example.com/x", "https://user:pw@example.com/x", "ftp://example.com", "not a url"} {
		if _, err := NewWebhook(bad, "", nil, false); err == nil {
			t.Errorf("NewWebhook(%q) accepted", bad)
		} else if bad != "" && strings.Contains(err.Error(), bad) {
			t.Errorf("error repeats the URL: %v", err)
		}
	}
}

// smtpServer is a minimal relay. It advertises STARTTLS when starttls is set
// and records the session.
func smtpServer(t *testing.T, p *testpki.PKI, starttls bool) (addr string, log *[]string, data *string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	log, data = &[]string{}, new(string)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			r := bufio.NewReader(c)
			say := func(s string) { _, _ = io.WriteString(c, s+"\r\n") }
			say("220 mock")
			secure := false
			for {
				line, err := r.ReadString('\n')
				if err != nil {
					break
				}
				line = strings.TrimSpace(line)
				*log = append(*log, line)
				switch verb, _, _ := strings.Cut(strings.ToUpper(line), " "); verb {
				case "EHLO":
					switch {
					case secure:
						say("250-mock\r\n250 AUTH PLAIN")
					case starttls:
						say("250-mock\r\n250 STARTTLS")
					default:
						say("250 mock")
					}
				case "STARTTLS":
					say("220 go")
					tc := tls.Server(c, &tls.Config{Certificates: []tls.Certificate{p.Leaf}})
					if tc.Handshake() != nil {
						break
					}
					c, secure = tc, true
					r = bufio.NewReader(c)
				case "AUTH":
					say("235 ok")
				case "DATA":
					say("354 go")
					for {
						l, err := r.ReadString('\n')
						if err != nil || l == ".\r\n" {
							break
						}
						*data += l
					}
					say("250 ok")
				case "QUIT":
					say("221 bye")
				default:
					say("250 ok")
				}
			}
			c.Close()
		}
	}()
	return ln.Addr().String(), log, data
}

func TestEmail(t *testing.T) {
	p, err := testpki.New(netip.MustParseAddr("127.0.0.1"))
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(p.CAPEM)
	addr, log, data := smtpServer(t, p, true)
	e, err := NewEmail(addr, "DCIM <dcim@example.com>", []string{"noc@example.com", "b@example.com"}, "dcim", "FAKE_PASSWORD_smtp", roots)
	if err != nil {
		t.Fatal(err)
	}
	if got := e.Target(); got != "noc@example.com and 1 more" {
		t.Errorf("target %q", got)
	}
	if err := e.Send(context.Background(), Message{Subject: "[DCIM] 1 new alert", Text: "line one\ninlet 41 °C"}); err != nil {
		t.Fatal(err)
	}
	session := strings.Join(*log, "\n")
	if i, j := strings.Index(session, "STARTTLS"), strings.Index(session, "AUTH"); i < 0 || j < i {
		t.Errorf("credentials before TLS:\n%s", session)
	}
	for _, want := range []string{"Subject: [DCIM] 1 new alert\r\n", "line one\r\n", "inlet 41 =C2=B0C"} {
		if !strings.Contains(*data, want) {
			t.Errorf("message misses %q:\n%s", want, *data)
		}
	}

	plain, plog, _ := smtpServer(t, p, false)
	e, _ = NewEmail(plain, "dcim@example.com", []string{"noc@example.com"}, "dcim", "FAKE_PASSWORD_smtp", roots)
	if err := e.Send(context.Background(), Message{}); err == nil || err.Error() != "starttls_missing" {
		t.Errorf("relay without TLS: %v", err)
	}
	if s := strings.Join(*plog, "\n"); strings.Contains(s, "AUTH") || strings.Contains(s, "MAIL") {
		t.Errorf("something was sent without TLS:\n%s", s)
	}
	e, _ = NewEmail(addr, "dcim@example.com", []string{"noc@example.com"}, "", "", x509.NewCertPool())
	if err := e.Send(context.Background(), Message{}); err == nil || err.Error() != "tls_failed" {
		t.Errorf("untrusted relay: %v", err)
	}
	for _, bad := range []struct {
		addr, from string
		to         []string
		user, pass string
	}{{"relay", "a@b.c", []string{"a@b.c"}, "", ""}, {"relay:25", "x", []string{"a@b.c"}, "", ""}, {"relay:25", "a@b.c", nil, "", ""},
		{"relay:25", "a@b.c", []string{"a@b.c\r\nBcc: x@y.z"}, "", ""}, {"relay:25", "a@b.c", []string{"a@b.c"}, "u", ""}} {
		if _, err := NewEmail(bad.addr, bad.from, bad.to, bad.user, bad.pass, nil); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func TestOneLineNeutralisesChatMarkup(t *testing.T) {
	if got := oneLine("a <!channel> @here <https://x.example|klik>\u202e b\nc", 200); got != "a (!channel) ＠here (https://x.example|klik) b c" {
		t.Errorf("got %q", got)
	}
}
