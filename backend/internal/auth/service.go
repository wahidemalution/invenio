package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/netip"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/audit"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

var (
	// ErrInvalidCredentials is returned for unknown user, wrong password,
	// disabled or locked account alike, so responses do not reveal which.
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrInvalidCode        = errors.New("invalid verification code")
	ErrSessionInvalid     = errors.New("session invalid or expired")
	ErrConflict           = errors.New("conflict")
	ErrNotFound           = errors.New("not found")
	ErrPasswordReuse      = errors.New("new password must differ from the current one")
	ErrInvalidInput       = errors.New("invalid input")
)

type Config struct {
	SessionIdle      time.Duration
	SessionAbsolute  time.Duration
	LockoutThreshold int32
	LockoutMax       time.Duration
	TOTPIssuer       string
}

func DefaultConfig() Config {
	return Config{
		SessionIdle:      30 * time.Minute,
		SessionAbsolute:  12 * time.Hour,
		LockoutThreshold: 5,
		LockoutMax:       time.Hour,
		TOTPIssuer:       "Invenio DCIM",
	}
}

// Meta is request context recorded in sessions and audit events.
type Meta struct {
	IP        *netip.Addr
	UserAgent string
	RequestID string
}

type Service struct {
	pool   *pgxpool.Pool
	q      *store.Queries
	hasher *Hasher
	mfaKey secrets.KeyWrapper
	cfg    Config
	now    func() time.Time
}

func NewService(pool *pgxpool.Pool, hasher *Hasher, mfaKey secrets.KeyWrapper, cfg Config) *Service {
	return &Service{pool: pool, q: store.New(pool), hasher: hasher, mfaKey: mfaKey, cfg: cfg, now: time.Now}
}

// SetClock is for tests.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

func (s *Service) Queries() *store.Queries { return s.q }

func (s *Service) tx(ctx context.Context, fn func(q *store.Queries) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error { return fn(s.q.WithTx(tx)) })
}

func (s *Service) audit(ctx context.Context, q *store.Queries, ev audit.Event, m Meta) error {
	ev.RequestID, ev.IP = m.RequestID, m.IP
	return audit.Record(ctx, q, ev)
}

// --- Sessions -------------------------------------------------------------

// Session is the authenticated state attached to a request.
type Session struct {
	ID                uuid.UUID
	UserID            uuid.UUID
	CSRFToken         string
	MFAVerified       bool
	ReauthAt          *time.Time
	IdleExpiresAt     time.Time
	AbsoluteExpiresAt time.Time
}

// Complete reports whether the session has passed every required factor.
func (s *Session) Complete(p *Principal) bool { return s.MFAVerified || !p.MFAEnabled }

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func HashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func NormalizeUsername(u string) string { return strings.ToLower(strings.TrimSpace(u)) }

type LoginResult struct {
	Token       string
	Session     Session
	MFARequired bool
}

func (s *Service) lockFor(failures int32) *time.Time {
	if failures < s.cfg.LockoutThreshold {
		return nil
	}
	d := time.Minute << min(failures-s.cfg.LockoutThreshold, 10)
	d = min(d, s.cfg.LockoutMax)
	t := s.now().Add(d)
	return &t
}

func (s *Service) Login(ctx context.Context, username, password string, m Meta) (*LoginResult, error) {
	username = NormalizeUsername(username)
	if ValidateUsername(username) != nil || password == "" || utf8.RuneCountInString(password) > MaxPasswordLength {
		_, _ = s.hasher.Verify(ctx, password, "")
		return nil, ErrInvalidCredentials
	}
	u, err := s.q.GetUserByUsername(ctx, username)
	if errors.Is(err, pgx.ErrNoRows) {
		_, _ = s.hasher.Verify(ctx, password, "")
		_ = s.audit(ctx, s.q, audit.Event{ActorUsername: username, Action: "auth.login", Result: audit.Failure,
			Details: map[string]any{"reason": "invalid_credentials"}}, m)
		return nil, ErrInvalidCredentials
	}
	if err != nil {
		return nil, err
	}

	ok, verr := s.hasher.Verify(ctx, password, u.PasswordHash)
	now := s.now()
	blocked := u.DisabledAt != nil || (u.LockedUntil != nil && u.LockedUntil.After(now))
	if verr != nil || !ok || blocked {
		reason := "invalid_credentials"
		switch {
		case u.DisabledAt != nil:
			reason = "disabled"
		case u.LockedUntil != nil && u.LockedUntil.After(now):
			reason = "locked"
		}
		if reason == "invalid_credentials" {
			failures := u.FailedLoginCount + 1
			if _, err := s.q.RecordLoginFailure(ctx, store.RecordLoginFailureParams{ID: u.ID, LockedUntil: s.lockFor(failures)}); err != nil {
				return nil, err
			}
		}
		_ = s.audit(ctx, s.q, audit.Event{ActorID: &u.ID, ActorUsername: u.Username, Action: "auth.login",
			EntityType: "user", EntityID: u.ID.String(), Result: audit.Failure, Details: map[string]any{"reason": reason}}, m)
		return nil, ErrInvalidCredentials
	}

	token, err := randomToken(32)
	if err != nil {
		return nil, err
	}
	csrf, err := randomToken(32)
	if err != nil {
		return nil, err
	}
	var res *LoginResult
	err = s.tx(ctx, func(q *store.Queries) error {
		if err := q.RecordLoginSuccess(ctx, u.ID); err != nil {
			return err
		}
		if s.hasher.NeedsRehash(u.PasswordHash) {
			if h, err := s.hasher.Hash(ctx, password); err == nil {
				if err := q.UpdatePassword(ctx, store.UpdatePasswordParams{ID: u.ID, PasswordHash: h, MustChangePassword: u.MustChangePassword}); err != nil {
					return err
				}
			}
		}
		ua := truncate(m.UserAgent, 200)
		sess, err := q.CreateSession(ctx, store.CreateSessionParams{
			TokenHash: HashToken(token), UserID: u.ID, CsrfToken: csrf,
			MfaVerified:       !u.MfaEnabled,
			IdleExpiresAt:     now.Add(s.cfg.SessionIdle),
			AbsoluteExpiresAt: now.Add(s.cfg.SessionAbsolute),
			Ip:                m.IP, UserAgent: &ua,
		})
		if err != nil {
			return err
		}
		res = &LoginResult{Token: token, MFARequired: u.MfaEnabled, Session: Session{
			ID: sess.ID, UserID: u.ID, CSRFToken: csrf, MFAVerified: sess.MfaVerified,
			IdleExpiresAt: sess.IdleExpiresAt, AbsoluteExpiresAt: sess.AbsoluteExpiresAt,
		}}
		return s.audit(ctx, q, audit.Event{ActorID: &u.ID, ActorUsername: u.Username, Action: "auth.login",
			EntityType: "session", EntityID: sess.ID.String(), Result: audit.Success,
			Details: map[string]any{"mfa_required": u.MfaEnabled}}, m)
	})
	return res, err
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

// Authenticate resolves a session token into a session and principal.
func (s *Service) Authenticate(ctx context.Context, token string) (*Session, *Principal, error) {
	return s.authenticate(ctx, token, true)
}

// Check validates a session without extending its idle window, for long
// lived streams: an open tab alone must not keep a session alive.
func (s *Service) Check(ctx context.Context, token string) (*Session, *Principal, error) {
	return s.authenticate(ctx, token, false)
}

func (s *Service) authenticate(ctx context.Context, token string, touch bool) (*Session, *Principal, error) {
	if token == "" || len(token) > 128 {
		return nil, nil, ErrSessionInvalid
	}
	row, err := s.q.GetActiveSessionByTokenHash(ctx, HashToken(token))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, ErrSessionInvalid
	}
	if err != nil {
		return nil, nil, err
	}
	now := s.now()
	if row.DisabledAt != nil || !now.Before(row.IdleExpiresAt) || !now.Before(row.AbsoluteExpiresAt) {
		return nil, nil, ErrSessionInvalid
	}
	// Extend the idle window at most once a minute to limit writes.
	newIdle := now.Add(s.cfg.SessionIdle)
	if newIdle.After(row.AbsoluteExpiresAt) {
		newIdle = row.AbsoluteExpiresAt
	}
	if touch && newIdle.Sub(row.IdleExpiresAt) > time.Minute {
		if err := s.q.TouchSession(ctx, store.TouchSessionParams{ID: row.ID, IdleExpiresAt: newIdle}); err != nil {
			return nil, nil, err
		}
		row.IdleExpiresAt = newIdle
	}
	p, err := s.loadPrincipal(ctx, s.q, row.UserID, row.Username, row.DisplayName, row.MustChangePassword, row.MfaEnabled)
	if err != nil {
		return nil, nil, err
	}
	return &Session{
		ID: row.ID, UserID: row.UserID, CSRFToken: row.CsrfToken, MFAVerified: row.MfaVerified,
		ReauthAt: row.ReauthAt, IdleExpiresAt: row.IdleExpiresAt, AbsoluteExpiresAt: row.AbsoluteExpiresAt,
	}, p, nil
}

func (s *Service) loadPrincipal(ctx context.Context, q *store.Queries, id uuid.UUID, username, display string, mustChange, mfa bool) (*Principal, error) {
	rows, err := q.ListPermissionGrantsForUser(ctx, id)
	if err != nil {
		return nil, err
	}
	p := &Principal{UserID: id, Username: username, DisplayName: display, MustChangePassword: mustChange, MFAEnabled: mfa}
	for _, r := range rows {
		p.Grants = append(p.Grants, Grant{Permission: Permission(r.PermissionKey), SiteID: r.SiteID})
	}
	return p, nil
}

func (s *Service) Logout(ctx context.Context, sess *Session, p *Principal, m Meta) error {
	return s.tx(ctx, func(q *store.Queries) error {
		if err := q.RevokeSession(ctx, sess.ID); err != nil {
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.logout",
			EntityType: "session", EntityID: sess.ID.String(), Result: audit.Success}, m)
	})
}

// RecentReauth reports whether the session re-authenticated within window.
func (s *Service) RecentReauth(sess *Session, window time.Duration) bool {
	return sess.ReauthAt != nil && s.now().Sub(*sess.ReauthAt) <= window
}

// --- Passwords --------------------------------------------------------------

func (s *Service) ChangePassword(ctx context.Context, sess *Session, p *Principal, current, next string, m Meta) error {
	u, err := s.q.GetUserByID(ctx, p.UserID)
	if err != nil {
		return err
	}
	ok, err := s.hasher.Verify(ctx, current, u.PasswordHash)
	if err != nil || !ok {
		_ = s.audit(ctx, s.q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.password_change",
			EntityType: "user", EntityID: p.UserID.String(), Result: audit.Failure, Details: map[string]any{"reason": "wrong_current"}}, m)
		return ErrInvalidCredentials
	}
	if subtle.ConstantTimeCompare([]byte(current), []byte(next)) == 1 {
		return ErrPasswordReuse
	}
	hash, err := s.hasher.Hash(ctx, next)
	if err != nil {
		return err
	}
	return s.tx(ctx, func(q *store.Queries) error {
		if err := q.UpdatePassword(ctx, store.UpdatePasswordParams{ID: p.UserID, PasswordHash: hash, MustChangePassword: false}); err != nil {
			return err
		}
		n, err := q.RevokeUserSessions(ctx, store.RevokeUserSessionsParams{UserID: p.UserID, ExceptSessionID: sess.ID})
		if err != nil {
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.password_change",
			EntityType: "user", EntityID: p.UserID.String(), Result: audit.Success, Details: map[string]any{"other_sessions_revoked": n}}, m)
	})
}

// Reauth confirms the password (and TOTP when enabled) for sensitive actions.
func (s *Service) Reauth(ctx context.Context, sess *Session, p *Principal, password, code string, m Meta) error {
	u, err := s.q.GetUserByID(ctx, p.UserID)
	if err != nil {
		return err
	}
	ok, err := s.hasher.Verify(ctx, password, u.PasswordHash)
	if err == nil && ok && u.MfaEnabled {
		ok, err = s.checkTOTP(ctx, p.UserID, code)
	}
	result := audit.Success
	if err != nil || !ok {
		result = audit.Failure
	}
	return s.tx(ctx, func(q *store.Queries) error {
		if result == audit.Success {
			if err := q.SetSessionReauth(ctx, sess.ID); err != nil {
				return err
			}
		}
		if err := s.audit(ctx, q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.reauth",
			EntityType: "session", EntityID: sess.ID.String(), Result: result}, m); err != nil {
			return err
		}
		if result != audit.Success {
			return ErrInvalidCredentials
		}
		return nil
	})
}

// --- MFA (TOTP) ----------------------------------------------------------------

type TOTPSetup struct {
	Secret string
	URI    string
}

func (s *Service) SetupTOTP(ctx context.Context, p *Principal, m Meta) (*TOTPSetup, error) {
	if p.MFAEnabled {
		return nil, ErrConflict
	}
	secret, err := NewTOTPSecret()
	if err != nil {
		return nil, err
	}
	defer clear(secret)
	env, err := secrets.Seal(s.mfaKey, uuid.New(), 1, secrets.PurposeMFATOTP, secret)
	if err != nil {
		return nil, err
	}
	err = s.tx(ctx, func(q *store.Queries) error {
		if err := insertEnvelope(ctx, q, env); err != nil {
			return err
		}
		if err := q.UpsertPendingTOTP(ctx, store.UpsertPendingTOTPParams{UserID: p.UserID, SecretID: env.ID, SecretVersion: env.Version}); err != nil {
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.mfa_setup",
			EntityType: "user", EntityID: p.UserID.String(), Result: audit.Success}, m)
	})
	if err != nil {
		return nil, err
	}
	return &TOTPSetup{Secret: EncodeTOTPSecret(secret), URI: TOTPURI(s.cfg.TOTPIssuer, p.Username, secret)}, nil
}

func insertEnvelope(ctx context.Context, q *store.Queries, e *secrets.Envelope) error {
	return q.InsertSecretEnvelope(ctx, store.InsertSecretEnvelopeParams{
		ID: e.ID, Version: e.Version, Purpose: string(e.Purpose), Alg: e.Alg, KeyID: e.KeyID,
		WrappedDek: e.WrappedDEK, Nonce: e.Nonce, Ciphertext: e.Ciphertext,
	})
}

func (s *Service) totpSecret(ctx context.Context, q *store.Queries, rec store.MfaTotp) ([]byte, error) {
	row, err := q.GetSecretEnvelope(ctx, store.GetSecretEnvelopeParams{ID: rec.SecretID, Version: rec.SecretVersion})
	if err != nil {
		return nil, err
	}
	return secrets.Open(s.mfaKey, &secrets.Envelope{
		ID: row.ID, Version: row.Version, Purpose: secrets.Purpose(row.Purpose), Alg: row.Alg, KeyID: row.KeyID,
		WrappedDEK: row.WrappedDek, Nonce: row.Nonce, Ciphertext: row.Ciphertext,
	})
}

// ConfirmTOTP activates MFA after the user proves the authenticator works,
// and returns one-time recovery codes (shown once, stored hashed).
func (s *Service) ConfirmTOTP(ctx context.Context, sess *Session, p *Principal, code string, m Meta) ([]string, error) {
	rec, err := s.q.GetTOTP(ctx, p.UserID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && rec.ConfirmedAt != nil) {
		return nil, ErrConflict
	}
	if err != nil {
		return nil, err
	}
	secret, err := s.totpSecret(ctx, s.q, rec)
	if err != nil {
		return nil, err
	}
	defer clear(secret)
	step, ok := VerifyTOTP(secret, code, s.now(), rec.LastUsedStep)
	if !ok {
		return nil, ErrInvalidCode
	}
	codes, err := NewRecoveryCodes()
	if err != nil {
		return nil, err
	}
	err = s.tx(ctx, func(q *store.Queries) error {
		n, err := q.ConfirmTOTP(ctx, store.ConfirmTOTPParams{UserID: p.UserID, LastUsedStep: step})
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrConflict
		}
		if err := q.SetMFAEnabled(ctx, store.SetMFAEnabledParams{ID: p.UserID, MfaEnabled: true}); err != nil {
			return err
		}
		if err := q.DeleteRecoveryCodes(ctx, p.UserID); err != nil {
			return err
		}
		for _, c := range codes {
			if err := q.InsertRecoveryCode(ctx, store.InsertRecoveryCodeParams{UserID: p.UserID, CodeHash: HashRecoveryCode(c)}); err != nil {
				return err
			}
		}
		if err := q.MarkSessionMFAVerified(ctx, sess.ID); err != nil {
			return err
		}
		// Other sessions were opened with the password alone.
		if _, err := q.RevokeUserSessions(ctx, store.RevokeUserSessionsParams{UserID: p.UserID, ExceptSessionID: sess.ID}); err != nil {
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.mfa_enabled",
			EntityType: "user", EntityID: p.UserID.String(), Result: audit.Success}, m)
	})
	if err != nil {
		return nil, err
	}
	return codes, nil
}

func (s *Service) checkTOTP(ctx context.Context, userID uuid.UUID, code string) (bool, error) {
	rec, err := s.q.GetTOTP(ctx, userID)
	if err != nil || rec.ConfirmedAt == nil {
		return false, nil
	}
	secret, err := s.totpSecret(ctx, s.q, rec)
	if err != nil {
		return false, err
	}
	defer clear(secret)
	step, ok := VerifyTOTP(secret, code, s.now(), rec.LastUsedStep)
	if !ok {
		return false, nil
	}
	// The conditional update makes each code single-use even under races.
	n, err := s.q.AdvanceTOTPStep(ctx, store.AdvanceTOTPStepParams{UserID: userID, LastUsedStep: step})
	return err == nil && n == 1, err
}

// VerifyMFA completes a login that requires a second factor. code may be a
// TOTP code or a recovery code.
func (s *Service) VerifyMFA(ctx context.Context, sess *Session, p *Principal, code string, m Meta) error {
	code = strings.TrimSpace(code)
	method := "totp"
	ok, err := false, error(nil)
	if len(code) == totpDigits {
		ok, err = s.checkTOTP(ctx, p.UserID, code)
	} else {
		method = "recovery_code"
		var n int64
		n, err = s.q.UseRecoveryCode(ctx, store.UseRecoveryCodeParams{UserID: p.UserID, CodeHash: HashRecoveryCode(code)})
		ok = err == nil && n == 1
	}
	if err != nil {
		return err
	}
	return s.tx(ctx, func(q *store.Queries) error {
		result := audit.Failure
		if ok {
			result = audit.Success
			if err := q.MarkSessionMFAVerified(ctx, sess.ID); err != nil {
				return err
			}
		}
		if err := s.audit(ctx, q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: "auth.mfa_verify",
			EntityType: "session", EntityID: sess.ID.String(), Result: result, Details: map[string]any{"method": method}}, m); err != nil {
			return err
		}
		if !ok {
			return ErrInvalidCode
		}
		return nil
	})
}
