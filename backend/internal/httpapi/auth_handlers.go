package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"invenio/backend/internal/auth"
)

type userDTO struct {
	ID                 string     `json:"id"`
	Username           string     `json:"username"`
	DisplayName        string     `json:"display_name"`
	MustChangePassword bool       `json:"must_change_password"`
	MFAEnabled         bool       `json:"mfa_enabled"`
	DisabledAt         *time.Time `json:"disabled_at,omitempty"`
	LastLoginAt        *time.Time `json:"last_login_at,omitempty"`
}

type permissionDTO struct {
	Permission string   `json:"permission"`
	AllSites   bool     `json:"all_sites"`
	SiteIDs    []string `json:"site_ids"`
}

type sessionDTO struct {
	MFAVerified       bool       `json:"mfa_verified"`
	MFAPending        bool       `json:"mfa_pending"`
	IdleExpiresAt     time.Time  `json:"idle_expires_at"`
	AbsoluteExpiresAt time.Time  `json:"absolute_expires_at"`
	ReauthAt          *time.Time `json:"reauth_at"`
}

type meResponse struct {
	User        userDTO         `json:"user"`
	Session     sessionDTO      `json:"session"`
	CSRFToken   string          `json:"csrf_token"`
	Permissions []permissionDTO `json:"permissions"`
}

func principalUser(p *auth.Principal) userDTO {
	return userDTO{ID: p.UserID.String(), Username: p.Username, DisplayName: p.DisplayName,
		MustChangePassword: p.MustChangePassword, MFAEnabled: p.MFAEnabled}
}

func (a *api) me(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	perms := []permissionDTO{}
	// Permissions are withheld until MFA is complete.
	if sess.Complete(p) {
		for perm, sc := range p.PermissionList() {
			d := permissionDTO{Permission: string(perm), AllSites: sc.All, SiteIDs: []string{}}
			for _, s := range sc.Sites {
				d.SiteIDs = append(d.SiteIDs, s.String())
			}
			perms = append(perms, d)
		}
	}
	writeJSON(w, http.StatusOK, meResponse{
		User: principalUser(p),
		Session: sessionDTO{MFAVerified: sess.MFAVerified, MFAPending: !sess.Complete(p),
			IdleExpiresAt: sess.IdleExpiresAt, AbsoluteExpiresAt: sess.AbsoluteExpiresAt, ReauthAt: sess.ReauthAt},
		CSRFToken:   sess.CSRFToken,
		Permissions: perms,
	})
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type loginResponse struct {
	MFARequired        bool   `json:"mfa_required"`
	MustChangePassword bool   `json:"must_change_password"`
	CSRFToken          string `json:"csrf_token"`
}

func (a *api) login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if !decode(w, r, &req) {
		return
	}
	m := a.meta(r)
	ipKey := "login-ip:"
	if m.IP != nil {
		ipKey += m.IP.String()
	}
	if !a.loginIP.Allow(ipKey) {
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many sign-in attempts. Wait a minute and try again.", nil)
		return
	}
	res, err := a.d.Auth.Login(r.Context(), req.Username, req.Password, m)
	if errors.Is(err, auth.ErrInvalidCredentials) {
		WriteError(w, r, http.StatusUnauthorized, "invalid_credentials", "Username or password is incorrect, or the account is locked.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	setSessionCookie(w, res.Token, int(time.Until(res.Session.AbsoluteExpiresAt).Seconds()))
	u, _ := a.d.Auth.Queries().GetUserByID(r.Context(), res.Session.UserID)
	writeJSON(w, http.StatusOK, loginResponse{MFARequired: res.MFARequired, MustChangePassword: u.MustChangePassword, CSRFToken: res.Session.CSRFToken})
}

func (a *api) logout(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	if err := a.d.Auth.Logout(r.Context(), sess, p, a.meta(r)); err != nil {
		a.internal(w, r, err)
		return
	}
	clearSessionCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

type codeRequest struct {
	Code string `json:"code"`
}

func (a *api) mfaVerify(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	if sess.Complete(p) {
		writeJSON(w, http.StatusOK, map[string]bool{"mfa_verified": true})
		return
	}
	var req codeRequest
	if !decode(w, r, &req) {
		return
	}
	key, userKey := "mfa:"+sess.ID.String(), "mfa:"+p.UserID.String()
	// The second limit spans sessions: signing in again gives no new guesses.
	if !a.mfaAttempts.Allow(key) || !a.sensitive.Allow(userKey) {
		// Too many wrong codes: end the half-authenticated session.
		_ = a.d.Auth.Logout(r.Context(), sess, p, a.meta(r))
		clearSessionCookie(w)
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many wrong codes. Sign in again.", nil)
		return
	}
	err := a.d.Auth.VerifyMFA(r.Context(), sess, p, req.Code, a.meta(r))
	if errors.Is(err, auth.ErrInvalidCode) {
		WriteError(w, r, http.StatusUnauthorized, "invalid_code", "The code is incorrect or already used.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	a.mfaAttempts.Reset(key)
	a.sensitive.Reset(userKey)
	writeJSON(w, http.StatusOK, map[string]bool{"mfa_verified": true})
}

type passwordChangeRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

func (a *api) changePassword(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	if !sess.Complete(p) {
		WriteError(w, r, http.StatusForbidden, "mfa_required", "Complete two-factor verification.", nil)
		return
	}
	var req passwordChangeRequest
	if !decode(w, r, &req) {
		return
	}
	if !a.sensitive.Allow("pw:" + p.UserID.String()) {
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again later.", nil)
		return
	}
	if err := auth.ValidatePasswordPolicy(req.NewPassword); err != nil {
		invalid(w, r, "new_password", "Password must be 12 to 256 characters.")
		return
	}
	err := a.d.Auth.ChangePassword(r.Context(), sess, p, req.CurrentPassword, req.NewPassword, a.meta(r))
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		WriteError(w, r, http.StatusUnauthorized, "invalid_credentials", "Current password is incorrect.", nil)
	case errors.Is(err, auth.ErrPasswordReuse):
		invalid(w, r, "new_password", "New password must differ from the current one.")
	case err != nil:
		a.internal(w, r, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

type reauthRequest struct {
	Password string `json:"password"`
	Code     string `json:"code"`
}

func (a *api) reauth(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	var req reauthRequest
	if !decode(w, r, &req) {
		return
	}
	if !a.sensitive.Allow("reauth:" + p.UserID.String()) {
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again later.", nil)
		return
	}
	err := a.d.Auth.Reauth(r.Context(), sess, p, req.Password, req.Code, a.meta(r))
	if errors.Is(err, auth.ErrInvalidCredentials) {
		WriteError(w, r, http.StatusUnauthorized, "invalid_credentials", "Password or code is incorrect.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type totpSetupResponse struct {
	Secret     string `json:"secret"`
	OTPAuthURI string `json:"otpauth_uri"`
}

func (a *api) totpSetup(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	if !sess.Complete(p) {
		WriteError(w, r, http.StatusForbidden, "mfa_required", "Complete two-factor verification.", nil)
		return
	}
	res, err := a.d.Auth.SetupTOTP(r.Context(), p, a.meta(r))
	if errors.Is(err, auth.ErrConflict) {
		WriteError(w, r, http.StatusConflict, "mfa_already_enabled", "Two-factor authentication is already enabled.", nil)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, totpSetupResponse{Secret: res.Secret, OTPAuthURI: res.URI})
}

func (a *api) totpConfirm(w http.ResponseWriter, r *http.Request) {
	sess, p := authFrom(r.Context())
	var req codeRequest
	if !decode(w, r, &req) {
		return
	}
	if !a.sensitive.Allow("totp:" + p.UserID.String()) {
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again later.", nil)
		return
	}
	codes, err := a.d.Auth.ConfirmTOTP(r.Context(), sess, p, req.Code, a.meta(r))
	switch {
	case errors.Is(err, auth.ErrInvalidCode):
		WriteError(w, r, http.StatusUnauthorized, "invalid_code", "The code is incorrect.", nil)
	case errors.Is(err, auth.ErrConflict):
		WriteError(w, r, http.StatusConflict, "mfa_setup_missing", "Start two-factor setup first.", nil)
	case err != nil:
		a.internal(w, r, err)
	default:
		writeJSON(w, http.StatusOK, map[string][]string{"recovery_codes": codes})
	}
}

func (a *api) internal(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, context.Canceled) && r.Context().Err() != nil {
		// The client went away; nothing to report and nobody to answer.
		a.d.Log.Info("request canceled by client", "request_id", RequestIDFrom(r.Context()))
		return
	}
	// Database messages are logged for operators, never returned to clients.
	a.d.Log.Error("request failed", "request_id", RequestIDFrom(r.Context()), "error", err.Error())
	WriteError(w, r, http.StatusInternalServerError, "internal_error", "An internal error occurred.", nil)
}
