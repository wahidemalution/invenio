package redfish

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sync"

	"github.com/google/uuid"
)

var (
	ErrAuthFailed       = errors.New("redfish: authentication failed")
	ErrPermissionDenied = errors.New("redfish: permission denied")
	ErrNotFound         = errors.New("redfish: resource not found")
	ErrProtocol         = errors.New("redfish: unexpected response")
)

// Credential is one BMC's own credential. Password is zeroed on Close.
type Credential struct {
	Username string
	Password []byte
	Version  int32
}

// SessionKey identifies a session: endpoint, purpose and credential version,
// so a replaced credential never reuses an old session (plan 8.3).
type SessionKey struct {
	EndpointID  uuid.UUID
	Purpose     string
	CredVersion int32
}

// Sessions keeps Redfish sessions in process memory. Tokens never leave it.
type Sessions struct {
	mu sync.Mutex
	m  map[SessionKey]*session
}

func NewSessions() *Sessions { return &Sessions{m: map[SessionKey]*session{}} }

type session struct {
	hc   *http.Client
	base *url.URL
	max  int64

	mu         sync.Mutex
	cred       Credential
	token      string
	location   *url.URL
	gen        uint64 // increments on every successful login
	authFailed bool   // sticky: no further logins with this credential
}

// Client returns the client for key, creating its session state on first
// use. Login happens lazily on the first authenticated GET.
func (s *Sessions) Client(key SessionKey, hc *http.Client, base *url.URL, cred Credential) *Client {
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, ok := s.m[key]
	if !ok {
		ss = &session{hc: hc, base: base, max: DefaultTransportOptions().MaxBody, cred: cred}
		s.m[key] = ss
	}
	return &Client{s: ss}
}

// Close logs out (DELETE of the session resource this client created) and
// forgets the token and password.
func (s *Sessions) Close(ctx context.Context, key SessionKey) {
	s.mu.Lock()
	ss, ok := s.m[key]
	delete(s.m, key)
	s.mu.Unlock()
	if !ok {
		return
	}
	ss.mu.Lock()
	defer ss.mu.Unlock()
	if ss.token != "" && ss.location != nil {
		if req, err := http.NewRequestWithContext(ctx, http.MethodDelete, ss.location.String(), nil); err == nil {
			req.Header.Set("X-Auth-Token", ss.token)
			if resp, err := ss.hc.Do(req); err == nil {
				resp.Body.Close()
			}
		}
	}
	ss.token, ss.location = "", nil
	clear(ss.cred.Password)
	ss.cred.Password = nil
}

// Client performs safe GETs against one BMC.
type Client struct{ s *session }

// GetPublic fetches a resource without a session (the service root).
func (c *Client) GetPublic(ctx context.Context, link string, v any) error {
	u, err := ResolveLink(c.s.base, link)
	if err != nil {
		return err
	}
	status, body, err := c.s.do(ctx, u, "")
	if err != nil {
		return err
	}
	return decode(status, body, v)
}

// Get fetches a resource with the session, logging in on first use and
// re-logging in once if the BMC answers 401 (plan 8.3).
func (c *Client) Get(ctx context.Context, link string, v any) error {
	u, err := ResolveLink(c.s.base, link)
	if err != nil {
		return err
	}
	tok, gen, err := c.s.ensure(ctx, 0)
	if err != nil {
		return err
	}
	status, body, err := c.s.do(ctx, u, tok)
	if err != nil {
		return err
	}
	if status == http.StatusUnauthorized {
		if tok, _, err = c.s.ensure(ctx, gen); err != nil {
			return err
		}
		if status, body, err = c.s.do(ctx, u, tok); err != nil {
			return err
		}
		if status == http.StatusUnauthorized {
			c.s.mu.Lock()
			c.s.authFailed = true
			c.s.mu.Unlock()
			return ErrAuthFailed
		}
	}
	return decode(status, body, v)
}

func decode(status int, body []byte, v any) error {
	switch {
	case status == http.StatusOK:
		if err := json.Unmarshal(body, v); err != nil {
			return ErrProtocol
		}
		return nil
	case status == http.StatusUnauthorized:
		return ErrAuthFailed
	case status == http.StatusForbidden:
		return ErrPermissionDenied
	case status == http.StatusNotFound:
		return ErrNotFound
	default:
		return ErrProtocol
	}
}

func (s *session) do(ctx context.Context, u *url.URL, token string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return 0, nil, ErrProtocol
	}
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("X-Auth-Token", token)
	}
	resp, err := s.hc.Do(req)
	if err != nil {
		return 0, nil, Classify(err)
	}
	body, err := ReadLimited(resp.Body, s.max)
	if err != nil {
		return 0, nil, Classify(err)
	}
	return resp.StatusCode, body, nil
}

// ensure returns a valid token. staleGen > 0 means the caller saw a 401
// with the token of that generation: log in again only if nobody else has
// already done so, so concurrent callers share one refresh.
func (s *session) ensure(ctx context.Context, staleGen uint64) (string, uint64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.authFailed {
		return "", 0, ErrAuthFailed
	}
	if s.token != "" && (staleGen == 0 || s.gen != staleGen) {
		return s.token, s.gen, nil
	}
	if s.cred.Password == nil {
		return "", 0, ErrAuthFailed
	}
	if err := s.login(ctx); err != nil {
		return "", 0, err
	}
	return s.token, s.gen, nil
}

// login runs with s.mu held.
func (s *session) login(ctx context.Context) error {
	var root struct {
		Links struct {
			Sessions struct {
				ID string `json:"@odata.id"`
			}
		}
	}
	sessionsLink := "/redfish/v1/SessionService/Sessions"
	if u, err := ResolveLink(s.base, "/redfish/v1"); err == nil {
		if status, body, err := s.do(ctx, u, ""); err == nil && status == http.StatusOK && json.Unmarshal(body, &root) == nil && root.Links.Sessions.ID != "" {
			sessionsLink = root.Links.Sessions.ID
		} else if err != nil {
			return err
		}
	}
	u, err := ResolveLink(s.base, sessionsLink)
	if err != nil {
		return err
	}
	payload, _ := json.Marshal(struct {
		UserName string
		Password string
	}{s.cred.Username, string(s.cred.Password)})
	// The request reads payload while it is sent; clear it afterwards.
	defer clear(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(payload))
	if err != nil {
		return ErrProtocol
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := s.hc.Do(req)
	if err != nil {
		return Classify(err)
	}
	defer resp.Body.Close()
	_, _ = ReadLimited(resp.Body, 64<<10)
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		s.authFailed = true
		return ErrAuthFailed
	case resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK:
		return ErrProtocol
	}
	tok := resp.Header.Get("X-Auth-Token")
	if tok == "" {
		return ErrProtocol
	}
	s.token = tok
	s.location = nil
	if loc := resp.Header.Get("Location"); loc != "" {
		// Absolute same-origin Location headers are common; accept only our
		// own origin and a valid session path, so logout never hits another
		// host or another resource.
		if lu, err := url.Parse(loc); err == nil && (lu.Host == "" || (lu.Scheme == "https" && lu.Host == s.base.Host)) {
			if v, err := ResolveLink(s.base, lu.RequestURI()); err == nil {
				s.location = v
			}
		}
	}
	s.gen++
	return nil
}
