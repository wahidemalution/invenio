package vault

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/google/uuid"
)

type conn struct {
	base string
	hc   *http.Client
}

func dial(base string, f Files) (*conn, error) {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, fmt.Errorf("the vault URL must be https")
	}
	c, err := clientTLS(f)
	if err != nil {
		return nil, err
	}
	return &conn{base: base, hc: &http.Client{Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport:     &http.Transport{TLSClientConfig: c, Proxy: nil, MaxIdleConnsPerHost: 8, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 5 * time.Second}}}, nil
}

func (c *conn) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.hc.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("%w: %w", ErrUnavailable, ctx.Err())
		}
		return ErrUnavailable
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	defer clear(b)
	if err != nil || resp.StatusCode >= 500 {
		return ErrUnavailable
	}
	if resp.StatusCode != http.StatusOK {
		var e Error
		if json.Unmarshal(b, &e) != nil || e.Code == "" {
			return ErrUnavailable
		}
		e.status = resp.StatusCode
		return &e
	}
	if out == nil {
		return nil
	}
	if json.Unmarshal(b, out) != nil {
		return ErrUnavailable
	}
	return nil
}

// Client is the API's side. It has no way to ask for a password.
type Client struct{ c *conn }

func NewClient(base string, f Files) (*Client, error) {
	c, err := dial(base, f)
	return &Client{c}, err
}

// NewTestClient talks to a handler without TLS; for tests of other packages.
func NewTestClient(base string, hc *http.Client) *Client { return &Client{&conn{base, hc}} }

func credPath(id uuid.UUID, op string) string { return "/v1/credentials/" + id.String() + op }

func (c *Client) meta(ctx context.Context, method, path string, in any) (Meta, error) {
	var m Meta
	err := c.c.do(ctx, method, path, in, &m)
	return m, err
}

func (c *Client) Create(ctx context.Context, cr Credential, actor *uuid.UUID) (Meta, error) {
	return c.meta(ctx, "POST", "/v1/credentials", write[Credential]{actor, cr})
}

func (c *Client) Replace(ctx context.Context, cr Credential, actor *uuid.UUID) (Meta, error) {
	return c.meta(ctx, "PUT", credPath(cr.ID, ""), write[Credential]{actor, cr})
}

func (c *Client) Rename(ctx context.Context, id uuid.UUID, label string, actor *uuid.UUID) (Meta, error) {
	return c.meta(ctx, "POST", credPath(id, "/label"), write[labelBody]{actor, labelBody{label}})
}

func (c *Client) Bind(ctx context.Context, id, device uuid.UUID, actor *uuid.UUID) (Meta, error) {
	return c.meta(ctx, "POST", credPath(id, "/bind"), write[deviceBody]{actor, deviceBody{device}})
}

func (c *Client) Detach(ctx context.Context, id, device uuid.UUID, actor *uuid.UUID) (Meta, error) {
	return c.meta(ctx, "POST", credPath(id, "/detach"), write[deviceBody]{actor, deviceBody{device}})
}

func (c *Client) Retire(ctx context.Context, id uuid.UUID, actor *uuid.UUID) (Meta, error) {
	return c.meta(ctx, "POST", credPath(id, "/retire"), write[struct{}]{Actor: actor})
}

// stageChunk keeps a request below the body limit even when every
// credential carries the largest CA bundle.
const stageChunk = 100

func (c *Client) Stage(ctx context.Context, cs []Credential) error {
	for len(cs) > 0 {
		n := min(len(cs), stageChunk)
		if err := c.c.do(ctx, "POST", "/v1/staged", write[[]Credential]{Body: cs[:n]}, nil); err != nil {
			return err
		}
		cs = cs[n:]
	}
	return nil
}

func (c *Client) Activate(ctx context.Context, as []Activation, actor *uuid.UUID) error {
	if len(as) == 0 {
		return nil
	}
	return c.c.do(ctx, "POST", "/v1/staged/activate", write[[]Activation]{actor, as}, nil)
}

func (c *Client) Discard(ctx context.Context, ids []uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	return c.c.do(ctx, "POST", "/v1/staged/discard", write[[]uuid.UUID]{Body: ids}, nil)
}

func (c *Client) List(ctx context.Context) ([]Meta, error) {
	var out []Meta
	after := uuid.Nil
	for {
		var page []Meta
		if err := c.c.do(ctx, "GET", "/v1/credentials?after="+after.String(), nil, &page); err != nil {
			return nil, err
		}
		if len(page) == 0 {
			return out, nil
		}
		out = append(out, page...)
		after = page[len(page)-1].ID
	}
}

func (c *Client) Access(ctx context.Context, id uuid.UUID, before int64, limit int) ([]AccessEntry, error) {
	var out []AccessEntry
	err := c.c.do(ctx, "GET", credPath(id, "/access?before="+strconv.FormatInt(before, 10)+"&limit="+strconv.Itoa(limit)), nil, &out)
	return out, err
}

func (c *Client) Status(ctx context.Context) (Status, error) {
	var st Status
	err := c.c.do(ctx, "GET", "/v1/status", nil, &st)
	return st, err
}

// CollectorClient can ask for one credential at a time, nothing else.
type CollectorClient struct{ c *conn }

func NewCollectorClient(base string, f Files) (*CollectorClient, error) {
	c, err := dial(base, f)
	return &CollectorClient{c}, err
}

func NewTestCollectorClient(base string, hc *http.Client) *CollectorClient {
	return &CollectorClient{&conn{base, hc}}
}

func (c *CollectorClient) Release(ctx context.Context, id uuid.UUID, version int32, purpose string) (*Released, error) {
	var out Released
	if err := c.c.do(ctx, "POST", credPath(id, "/release"), releaseBody{version, purpose}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
