package auth

import (
	"slices"

	"github.com/google/uuid"
)

type Permission string

const (
	PermInventoryRead     Permission = "inventory.read"
	PermMonitoringRead    Permission = "monitoring.read"
	PermMonitoringSync    Permission = "monitoring.sync"
	PermInventoryWrite    Permission = "inventory.write"
	PermAlertsAck         Permission = "alerts.ack"
	PermCredentialsManage Permission = "credentials.manage"
	PermPowerRequest      Permission = "power.request"
	PermPowerRequestForce Permission = "power.request_force"
	PermPowerApprove      Permission = "power.approve"
	PermUsersManage       Permission = "users.manage"
	PermAuditRead         Permission = "audit.read"
	PermAuditReadSite     Permission = "audit.read_site"
	PermSystemRead        Permission = "system.read"
	PermSystemManage      Permission = "system.manage"
)

// Grant is one permission held globally (SiteID nil) or for one site.
type Grant struct {
	Permission Permission
	SiteID     *uuid.UUID
}

// Principal is the authenticated user for one request. Authorization is
// default-deny: no grant, no access.
type Principal struct {
	UserID             uuid.UUID
	Username           string
	DisplayName        string
	MustChangePassword bool
	MFAEnabled         bool
	Grants             []Grant
}

// Scope is the set of sites where a permission applies.
type Scope struct {
	All   bool
	Sites []uuid.UUID
}

func (s Scope) Empty() bool { return !s.All && len(s.Sites) == 0 }

func (s Scope) Contains(site uuid.UUID) bool {
	return s.All || slices.Contains(s.Sites, site)
}

// ScopeFor returns where the principal holds perm.
func (p *Principal) ScopeFor(perm Permission) Scope {
	var sc Scope
	if p == nil {
		return sc
	}
	for _, g := range p.Grants {
		if g.Permission != perm {
			continue
		}
		if g.SiteID == nil {
			return Scope{All: true}
		}
		if !slices.Contains(sc.Sites, *g.SiteID) {
			sc.Sites = append(sc.Sites, *g.SiteID)
		}
	}
	return sc
}

// Can reports whether perm is held for site. Pass uuid.Nil for actions that
// are not tied to a site; those require a global grant.
func (p *Principal) Can(perm Permission, site uuid.UUID) bool {
	sc := p.ScopeFor(perm)
	if site == uuid.Nil {
		return sc.All
	}
	return sc.Contains(site)
}

// CanAnywhere reports whether perm is held for at least one site.
func (p *Principal) CanAnywhere(perm Permission) bool { return !p.ScopeFor(perm).Empty() }

// PermissionList returns distinct permissions with their scope, for /auth/me.
func (p *Principal) PermissionList() map[Permission]Scope {
	out := map[Permission]Scope{}
	for _, g := range p.Grants {
		if _, done := out[g.Permission]; !done {
			out[g.Permission] = p.ScopeFor(g.Permission)
		}
	}
	return out
}
