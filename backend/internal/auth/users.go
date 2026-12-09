package auth

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"invenio/backend/internal/audit"
	"invenio/backend/internal/store"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,63}$`)

func ValidateUsername(u string) error {
	if !usernamePattern.MatchString(u) {
		return ErrInvalidInput
	}
	return nil
}

func validDisplayName(d string) bool {
	d = strings.TrimSpace(d)
	return d != "" && utf8.RuneCountInString(d) <= 200
}

func isUniqueViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}

func isFKViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23503"
}

// BootstrapAdmin creates the first user with a global security_admin grant.
// It refuses if any user exists. The password must be changed at first login.
func (s *Service) BootstrapAdmin(ctx context.Context, username, display, password string) (uuid.UUID, error) {
	username = NormalizeUsername(username)
	if ValidateUsername(username) != nil || !validDisplayName(display) {
		return uuid.Nil, ErrInvalidInput
	}
	hash, err := s.hasher.Hash(ctx, password)
	if err != nil {
		return uuid.Nil, err
	}
	var id uuid.UUID
	err = s.tx(ctx, func(q *store.Queries) error {
		// Serialise concurrent bootstrap attempts.
		if err := q.LockBootstrap(ctx); err != nil {
			return err
		}
		n, err := q.CountUsers(ctx)
		if err != nil {
			return err
		}
		if n > 0 {
			return ErrConflict
		}
		u, err := q.CreateUser(ctx, store.CreateUserParams{Username: username, DisplayName: strings.TrimSpace(display), PasswordHash: hash, MustChangePassword: true})
		if err != nil {
			if isUniqueViolation(err) {
				return ErrConflict
			}
			return err
		}
		id = u.ID
		if _, err := q.CreateRoleGrant(ctx, store.CreateRoleGrantParams{UserID: u.ID, RoleKey: "security_admin", GrantedBy: &u.ID}); err != nil {
			return err
		}
		return audit.Record(ctx, q, audit.Event{ActorID: &u.ID, ActorUsername: username, Action: "users.bootstrap_admin",
			EntityType: "user", EntityID: u.ID.String(), Result: audit.Success, Details: map[string]any{"role": "security_admin", "scope": "global"}})
	})
	return id, err
}

func (s *Service) CreateUser(ctx context.Context, actor *Principal, username, display, tempPassword string, m Meta) (store.User, error) {
	username = NormalizeUsername(username)
	if ValidateUsername(username) != nil || !validDisplayName(display) {
		return store.User{}, ErrInvalidInput
	}
	hash, err := s.hasher.Hash(ctx, tempPassword)
	if err != nil {
		return store.User{}, err
	}
	var u store.User
	err = s.tx(ctx, func(q *store.Queries) error {
		u, err = q.CreateUser(ctx, store.CreateUserParams{Username: username, DisplayName: strings.TrimSpace(display), PasswordHash: hash, MustChangePassword: true})
		if err != nil {
			if isUniqueViolation(err) {
				return ErrConflict
			}
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &actor.UserID, ActorUsername: actor.Username, Action: "users.create",
			EntityType: "user", EntityID: u.ID.String(), Result: audit.Success, Details: map[string]any{"username": username}}, m)
	})
	return u, err
}

// ResetPassword sets a temporary password, forces a change and ends the
// user's sessions.
func (s *Service) ResetPassword(ctx context.Context, actor *Principal, userID uuid.UUID, tempPassword string, m Meta) error {
	hash, err := s.hasher.Hash(ctx, tempPassword)
	if err != nil {
		return err
	}
	return s.tx(ctx, func(q *store.Queries) error {
		if _, err := q.GetUserByID(ctx, userID); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if err := q.UpdatePassword(ctx, store.UpdatePasswordParams{ID: userID, PasswordHash: hash, MustChangePassword: true}); err != nil {
			return err
		}
		if _, err := q.RevokeUserSessions(ctx, store.RevokeUserSessionsParams{UserID: userID, ExceptSessionID: uuid.Nil}); err != nil {
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &actor.UserID, ActorUsername: actor.Username, Action: "users.password_reset",
			EntityType: "user", EntityID: userID.String(), Result: audit.Success}, m)
	})
}

func (s *Service) SetDisabled(ctx context.Context, actor *Principal, userID uuid.UUID, disabled bool, m Meta) (store.User, error) {
	if disabled && userID == actor.UserID {
		return store.User{}, ErrConflict // cannot lock yourself out
	}
	var at *time.Time
	if disabled {
		t := s.now()
		at = &t
	}
	var u store.User
	err := s.tx(ctx, func(q *store.Queries) error {
		var err error
		u, err = q.SetUserDisabled(ctx, store.SetUserDisabledParams{ID: userID, DisabledAt: at})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if disabled {
			if _, err := q.RevokeUserSessions(ctx, store.RevokeUserSessionsParams{UserID: userID, ExceptSessionID: uuid.Nil}); err != nil {
				return err
			}
		}
		action := "users.enable"
		if disabled {
			action = "users.disable"
		}
		return s.audit(ctx, q, audit.Event{ActorID: &actor.UserID, ActorUsername: actor.Username, Action: action,
			EntityType: "user", EntityID: userID.String(), Result: audit.Success}, m)
	})
	return u, err
}

func (s *Service) GrantRole(ctx context.Context, actor *Principal, userID uuid.UUID, roleKey string, siteID *uuid.UUID, m Meta) (uuid.UUID, error) {
	var id uuid.UUID
	err := s.tx(ctx, func(q *store.Queries) error {
		var err error
		id, err = q.CreateRoleGrant(ctx, store.CreateRoleGrantParams{UserID: userID, RoleKey: roleKey, SiteID: siteID, GrantedBy: &actor.UserID})
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return ErrInvalidInput // unknown role
		case isUniqueViolation(err):
			return ErrConflict
		case isFKViolation(err):
			return ErrNotFound
		case err != nil:
			return err
		}
		details := map[string]any{"role": roleKey, "scope": "global"}
		if siteID != nil {
			details["scope"] = "site"
		}
		return s.audit(ctx, q, audit.Event{ActorID: &actor.UserID, ActorUsername: actor.Username, Action: "users.grant_role",
			EntityType: "user", EntityID: userID.String(), SiteID: siteID, Result: audit.Success, Details: details}, m)
	})
	return id, err
}

func (s *Service) RevokeRole(ctx context.Context, actor *Principal, userID, grantID uuid.UUID, m Meta) error {
	return s.tx(ctx, func(q *store.Queries) error {
		row, err := q.DeleteRoleGrant(ctx, store.DeleteRoleGrantParams{ID: grantID, UserID: userID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return s.audit(ctx, q, audit.Event{ActorID: &actor.UserID, ActorUsername: actor.Username, Action: "users.revoke_role",
			EntityType: "user", EntityID: userID.String(), SiteID: row.SiteID, Result: audit.Success,
			Details: map[string]any{"grant_id": grantID.String()}}, m)
	})
}
