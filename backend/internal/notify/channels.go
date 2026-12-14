package notify

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"strings"
	"time"
)

const sendTimeout = 15 * time.Second

// Channel delivers messages. Target is shown to operators and must not
// contain a secret.
type Channel interface {
	Name() string
	Target() string
	Send(ctx context.Context, m Message) error
}

// codeError is an error whose text is a stable code, safe to store and show.
type codeError string

func (e codeError) Error() string { return string(e) }

// Code returns the stable code of a send error.
func Code(err error) string {
	var c codeError
	if errors.As(err, &c) {
		return string(c)
	}
	var ne net.Error
	var ce *tls.CertificateVerificationError
	var ue x509.UnknownAuthorityError
	var he x509.HostnameError
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &ne) && ne.Timeout():
		return "timeout"
	case errors.As(err, &ce), errors.As(err, &ue), errors.As(err, &he):
		return "tls_failed"
	}
	return "unreachable"
}

// Webhook posts {"text": ...} to one URL. The URL often carries a token, so
// only its host is ever shown.
type Webhook struct {
	url    *url.URL
	chatID string
	client *http.Client
}

// NewWebhook accepts https URLs only, unless allowHTTP is set for tests.
func NewWebhook(raw, chatID string, roots *x509.CertPool, allowHTTP bool) (*Webhook, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && (!allowHTTP || u.Scheme != "http")) {
		return nil, errors.New("the webhook must be an https URL without user information")
	}
	return &Webhook{url: u, chatID: chatID, client: &http.Client{
		Timeout: sendTimeout,
		Transport: &http.Transport{Proxy: nil, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots},
			TLSHandshakeTimeout: 10 * time.Second, DisableKeepAlives: true},
		// A redirect would send the message somewhere nobody configured.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (w *Webhook) Name() string   { return "webhook" }
func (w *Webhook) Target() string { return w.url.Host }

func (w *Webhook) Send(ctx context.Context, m Message) error {
	body := map[string]string{"text": m.Text}
	if w.chatID != "" {
		body["chat_id"] = w.chatID
	}
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.url.String(), bytes.NewReader(b))
	if err != nil {
		return codeError("invalid_url")
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := w.client.Do(req)
	if err != nil {
		return codeError(Code(err)) // the original error contains the URL
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return codeError(fmt.Sprintf("http_%d", resp.StatusCode))
	}
	return nil
}

// Email sends through one SMTP relay. TLS is required: implicit on port 465,
// STARTTLS on every other port.
type Email struct {
	host, port string
	from       *mail.Address
	to         []*mail.Address
	user, pass string
	roots      *x509.CertPool
}

func NewEmail(addr, from string, to []string, user, pass string, roots *x509.CertPool) (*Email, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil || host == "" || port == "" {
		return nil, errors.New("the SMTP address must be host:port")
	}
	e := &Email{host: host, port: port, user: user, pass: pass, roots: roots}
	if e.from, err = mail.ParseAddress(from); err != nil {
		return nil, errors.New("the sender is not a valid email address")
	}
	for _, t := range to {
		a, err := mail.ParseAddress(strings.TrimSpace(t))
		if err != nil {
			return nil, errors.New("a recipient is not a valid email address")
		}
		e.to = append(e.to, a)
	}
	if len(e.to) == 0 {
		return nil, errors.New("at least one recipient is required")
	}
	if (user == "") != (pass == "") {
		return nil, errors.New("SMTP username and password belong together")
	}
	return e, nil
}

func (e *Email) Name() string { return "email" }

func (e *Email) Target() string {
	if len(e.to) == 1 {
		return e.to[0].Address
	}
	return fmt.Sprintf("%s dan %d lainnya", e.to[0].Address, len(e.to)-1)
}

func (e *Email) Send(ctx context.Context, m Message) error {
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	conf := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: e.host, RootCAs: e.roots}
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(e.host, e.port))
	if err != nil {
		return codeError(Code(err))
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	_ = conn.SetDeadline(deadline)
	if e.port == "465" {
		tc := tls.Client(conn, conf)
		if err := tc.HandshakeContext(ctx); err != nil {
			return codeError(Code(err))
		}
		conn = tc
	}
	c, err := smtp.NewClient(conn, e.host)
	if err != nil {
		return smtpCode(err)
	}
	defer c.Close()
	if e.port != "465" {
		if ok, _ := c.Extension("STARTTLS"); !ok {
			return codeError("starttls_missing")
		}
		if err := c.StartTLS(conf); err != nil {
			return smtpCode(err)
		}
	}
	if e.user != "" {
		if err := c.Auth(smtp.PlainAuth("", e.user, e.pass, e.host)); err != nil {
			return codeError("smtp_auth_failed")
		}
	}
	if err := c.Mail(e.from.Address); err != nil {
		return smtpCode(err)
	}
	for _, t := range e.to {
		if err := c.Rcpt(t.Address); err != nil {
			return smtpCode(err)
		}
	}
	wr, err := c.Data()
	if err != nil {
		return smtpCode(err)
	}
	if _, err := wr.Write(e.compose(m, time.Now())); err != nil {
		return smtpCode(err)
	}
	if err := wr.Close(); err != nil {
		return smtpCode(err)
	}
	_ = c.Quit() // accepted already; a failed goodbye must not send it twice
	return nil
}

func (e *Email) compose(m Message, now time.Time) []byte {
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	to := make([]string, len(e.to))
	for i, t := range e.to {
		to[i] = t.String()
	}
	_, domain, _ := strings.Cut(e.from.Address, "@")
	var b bytes.Buffer
	for _, h := range [][2]string{{"From", e.from.String()}, {"To", strings.Join(to, ", ")}, {"Subject", mime.QEncoding.Encode("utf-8", m.Subject)},
		{"Date", now.Format(time.RFC1123Z)}, {"Message-ID", "<" + hex.EncodeToString(id) + "@" + domain + ">"}, {"MIME-Version", "1.0"},
		{"Auto-Submitted", "auto-generated"}, {"Content-Type", "text/plain; charset=utf-8"}, {"Content-Transfer-Encoding", "quoted-printable"}} {
		b.WriteString(h[0] + ": " + h[1] + "\r\n")
	}
	b.WriteString("\r\n")
	q := quotedprintable.NewWriter(&b)
	_, _ = q.Write([]byte(strings.ReplaceAll(m.Text, "\n", "\r\n")))
	_ = q.Close()
	return b.Bytes()
}

func smtpCode(err error) error {
	var te *textproto.Error
	if errors.As(err, &te) {
		return codeError(fmt.Sprintf("smtp_%d", te.Code))
	}
	return codeError(Code(err))
}
