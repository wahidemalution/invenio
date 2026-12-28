package httpapi

import (
	"context"
	"crypto/subtle"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"

	"github.com/google/uuid"

	"invenio/backend/internal/audit"
	"invenio/backend/internal/auth"
)

// SessionCookie uses the __Host- prefix: Secure, Path=/, no Domain.
const SessionCookie = "__Host-dcim_session"

const CSRFHeader = "X-CSRF-Token"

type authCtxKey struct{}

type authState struct {
	sess *auth.Session
	p    *auth.Principal
}

func authFrom(ctx context.Context) (*auth.Session, *auth.Principal) {
	if st, ok := ctx.Value(authCtxKey{}).(*authState); ok {
		return st.sess, st.p
	}
	return nil, nil
}

func setSessionCookie(w http.ResponseWriter, token string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: SessionCookie, Value: token, Path: "/", MaxAge: maxAge,
		Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode,
	})
}

func clearSessionCookie(w http.ResponseWriter) { setSessionCookie(w, "", -1) }

// clientIP trusts X-Forwarded-For only from configured proxy ranges.
func clientIP(r *http.Request, trusted []netip.Prefix) *netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return nil
	}
	addr = addr.Unmap()
	if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" && inPrefixes(addr, trusted) {
		parts := strings.Split(fwd, ",")
		if a, err := netip.ParseAddr(strings.TrimSpace(parts[len(parts)-1])); err == nil {
			a = a.Unmap()
			return &a
		}
	}
	return &addr
}

func inPrefixes(a netip.Addr, ps []netip.Prefix) bool {
	for _, p := range ps {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

func (a *api) meta(r *http.Request) auth.Meta {
	return auth.Meta{IP: clientIP(r, a.d.TrustedProxies), UserAgent: r.UserAgent(), RequestID: RequestIDFrom(r.Context())}
}

// loadSession attaches the session (if any) to the request context. It does
// not reject requests; requireSession does.
func (a *api) loadSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(SessionCookie)
		if err != nil || c.Value == "" {
			next.ServeHTTP(w, r)
			return
		}
		sess, p, err := a.d.Auth.Authenticate(r.Context(), c.Value)
		if err != nil {
			if !errors.Is(err, auth.ErrSessionInvalid) {
				a.d.Log.Error("session lookup failed", "request_id", RequestIDFrom(r.Context()))
				WriteError(w, r, http.StatusServiceUnavailable, "unavailable", "The service is temporarily unavailable.", nil)
				return
			}
			clearSessionCookie(w)
			next.ServeHTTP(w, r)
			return
		}
		ctx := context.WithValue(r.Context(), authCtxKey{}, &authState{sess: sess, p: p})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func isUnsafe(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	return true
}

// checkOrigin rejects cross-origin mutations. Browsers always send Origin on
// POST/PATCH/DELETE from fetch, so a missing Origin is also rejected.
func (a *api) checkOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isUnsafe(r.Method) {
			origin := r.Header.Get("Origin")
			if !a.originAllowed(origin) {
				WriteError(w, r, http.StatusForbidden, "origin_rejected", "Request origin is not allowed.", nil)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *api) originAllowed(origin string) bool {
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	norm := u.Scheme + "://" + u.Host
	for _, o := range a.d.AllowedOrigins {
		if strings.EqualFold(o, norm) {
			return true
		}
	}
	return false
}

// requireSession rejects requests without a session, then enforces CSRF for
// mutations.
func (a *api) requireSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sess, _ := authFrom(r.Context())
		if sess == nil {
			WriteError(w, r, http.StatusUnauthorized, "unauthenticated", "Sign in to continue.", nil)
			return
		}
		if isUnsafe(r.Method) {
			got := r.Header.Get(CSRFHeader)
			if got == "" || subtle.ConstantTimeCompare([]byte(got), []byte(sess.CSRFToken)) != 1 {
				WriteError(w, r, http.StatusForbidden, "csrf_invalid", "The request could not be verified. Reload the page.", nil)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// requireComplete additionally demands a finished MFA step and no pending
// forced password change.
func (a *api) requireComplete(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sess, p := authFrom(r.Context())
		if !sess.Complete(p) {
			WriteError(w, r, http.StatusForbidden, "mfa_required", "Complete two-factor verification.", nil)
			return
		}
		if p.MustChangePassword {
			WriteError(w, r, http.StatusForbidden, "password_change_required", "Change your password to continue.", nil)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// deny writes 403 and records the denial in the audit trail.
func (a *api) deny(w http.ResponseWriter, r *http.Request, perm auth.Permission, site *uuid.UUID) {
	_, p := authFrom(r.Context())
	if p != nil {
		m := a.meta(r)
		_ = audit.Record(r.Context(), a.d.Auth.Queries(), audit.Event{
			ActorID: &p.UserID, ActorUsername: p.Username, Action: "authz.denied", SiteID: site,
			Result: audit.Denied, RequestID: m.RequestID, IP: m.IP,
			Details: map[string]any{"permission": string(perm), "method": r.Method, "path": r.URL.Path},
		})
	}
	WriteError(w, r, http.StatusForbidden, "forbidden", "You do not have permission for this action.", nil)
}

// requireGlobal guards routes whose action is not tied to one site.
func (a *api) requireGlobal(perm auth.Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, p := authFrom(r.Context())
			if !p.Can(perm, uuid.Nil) {
				a.deny(w, r, perm, nil)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
