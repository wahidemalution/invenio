package redfish

import (
	"context"
	"errors"
	"strings"
)

// Capability is the per-group support result (plan 8.2).
type Capability string

const (
	Supported        Capability = "supported"
	Unsupported      Capability = "unsupported"
	Unknown          Capability = "unknown"
	PermissionDenied Capability = "permission_denied"
)

// Groups recorded for every endpoint.
var Groups = []string{"host", "cpu", "memory", "storage", "network", "psu", "thermal", "logs", "firmware", "actions"}

const maxMembers = 64

type SystemIdentity struct {
	URI          string   `json:"uri"`
	Manufacturer *string  `json:"manufacturer"`
	Model        *string  `json:"model"`
	Serial       *string  `json:"serial"`
	ServiceTag   *string  `json:"service_tag"`
	UUID         *string  `json:"uuid"`
	PowerState   *string  `json:"power_state"`
	ResetTypes   []string `json:"reset_types,omitempty"`
}

type PartialError struct {
	Path string `json:"path"`
	Code string `json:"code"`
}

// Discovery is the sanitised result of capability and identity discovery.
type Discovery struct {
	Adapter        string                `json:"adapter"`
	AdapterRev     int                   `json:"adapter_revision"`
	RedfishVersion string                `json:"redfish_version"`
	Vendor         *string               `json:"vendor"`
	Firmware       *string               `json:"firmware"`
	Systems        []SystemIdentity      `json:"systems"`
	ChassisURIs    []string              `json:"chassis_uris"`
	ManagerURIs    []string              `json:"manager_uris"`
	Capabilities   map[string]Capability `json:"capabilities"`
	Partial        []PartialError        `json:"partial"`
}

// Adapter adds vendor-specific mapping on top of standard discovery.
type Adapter interface {
	Name() string
	Revision() int
	// Matches reports whether the adapter applies to this service root.
	Matches(root *ServiceRoot) bool
	// Refine edits a standard discovery result (documented OEM mapping).
	Refine(root *ServiceRoot, d *Discovery, systems []rawSystem)
}

type link struct {
	ID string `json:"@odata.id"`
}

// ServiceRoot holds the fields discovery reads from /redfish/v1.
type ServiceRoot struct {
	RedfishVersion string
	Vendor         *string
	Systems        *link
	Chassis        *link
	Managers       *link
	UpdateService  *link
	Oem            map[string]map[string]any
}

type collection struct {
	Members  []link
	NextLink string `json:"Members@odata.nextLink"`
}

type rawSystem struct {
	ID                 string `json:"@odata.id"`
	Manufacturer       *string
	Model              *string
	SerialNumber       *string
	SKU                *string
	UUID               *string
	PowerState         *string
	Processors         *link
	Memory             *link
	Storage            *link
	SimpleStorage      *link
	EthernetInterfaces *link
	NetworkInterfaces  *link
	LogServices        *link
	Links              struct{ ManagedBy []link }
	Actions            map[string]struct {
		Target    string   `json:"target"`
		Allowable []string `json:"ResetType@Redfish.AllowableValues"`
	}
}

type rawChassis struct {
	Power            *link
	PowerSubsystem   *link
	Thermal          *link
	ThermalSubsystem *link
}

var adapters = []Adapter{dellAdapter{}, genericAdapter{}}

// SelectAdapter picks the first adapter matching the root; generic last.
func SelectAdapter(root *ServiceRoot) Adapter {
	for _, a := range adapters {
		if a.Matches(root) {
			return a
		}
	}
	return genericAdapter{}
}

// Discover follows links from the service root (never hardcoded IDs),
// records identity and capabilities, and lets the matching adapter refine
// the result. Unsupported or forbidden groups are recorded, not failures;
// failure to read the root or the systems is an error.
func Discover(ctx context.Context, c *Client) (*Discovery, error) {
	var root ServiceRoot
	if err := c.GetPublic(ctx, "/redfish/v1", &root); err != nil {
		return nil, err
	}
	if root.Systems == nil || root.Systems.ID == "" {
		return nil, ErrProtocol
	}
	a := SelectAdapter(&root)
	d := &Discovery{Adapter: a.Name(), AdapterRev: a.Revision(), RedfishVersion: root.RedfishVersion, Vendor: root.Vendor, Capabilities: map[string]Capability{}}
	for _, g := range Groups {
		d.Capabilities[g] = Unknown
	}

	sysLinks, err := members(ctx, c, root.Systems.ID)
	if err != nil {
		return nil, err
	}
	if len(sysLinks) == 0 {
		return nil, ErrProtocol
	}
	var systems []rawSystem
	for _, l := range sysLinks {
		var s rawSystem
		if err := c.Get(ctx, l, &s); err != nil {
			if fatal(err) {
				return nil, err
			}
			d.partial(l, err)
			continue
		}
		s.ID = l
		systems = append(systems, s)
		d.Systems = append(d.Systems, identity(s))
	}
	if len(systems) == 0 {
		return nil, ErrProtocol
	}
	d.Capabilities["host"] = Supported

	// Capabilities come from the first system; a multi-system endpoint
	// needs an operator mapping anyway (ADR-0007 rule 6).
	s := systems[0]
	d.Capabilities["cpu"] = d.probe(ctx, c, s.Processors)
	d.Capabilities["memory"] = d.probe(ctx, c, s.Memory)
	d.Capabilities["storage"] = d.probe(ctx, c, first(s.Storage, s.SimpleStorage))
	d.Capabilities["network"] = d.probe(ctx, c, first(s.EthernetInterfaces, s.NetworkInterfaces))
	logs := s.LogServices
	if first(logs) == nil {
		sel, err := managerSEL(ctx, c, s.Links.ManagedBy)
		if err != nil {
			if fatal(err) {
				return nil, err
			}
			d.partial("manager log", err)
		}
		logs = &link{ID: sel}
	}
	d.Capabilities["logs"] = d.probe(ctx, c, logs)
	if r, ok := s.Actions["#ComputerSystem.Reset"]; ok && r.Target != "" {
		d.Capabilities["actions"] = Supported
	} else {
		d.Capabilities["actions"] = Unsupported
	}

	if root.Chassis != nil {
		chLinks, err := members(ctx, c, root.Chassis.ID)
		if err != nil && fatal(err) {
			return nil, err
		}
		d.ChassisURIs = chLinks
		if len(chLinks) > 0 {
			var ch rawChassis
			if err := c.Get(ctx, chLinks[0], &ch); err != nil {
				if fatal(err) {
					return nil, err
				}
				d.partial(chLinks[0], err)
			} else {
				d.Capabilities["psu"] = d.probe(ctx, c, first(ch.PowerSubsystem, ch.Power))
				d.Capabilities["thermal"] = d.probe(ctx, c, first(ch.ThermalSubsystem, ch.Thermal))
			}
		}
	} else {
		d.Capabilities["psu"], d.Capabilities["thermal"] = Unsupported, Unsupported
	}

	if root.Managers != nil {
		mLinks, err := members(ctx, c, root.Managers.ID)
		if err != nil && fatal(err) {
			return nil, err
		}
		d.ManagerURIs = mLinks
		if len(mLinks) > 0 {
			var m struct{ FirmwareVersion *string }
			if err := c.Get(ctx, mLinks[0], &m); err != nil {
				if fatal(err) {
					return nil, err
				}
				d.partial(mLinks[0], err)
			} else {
				d.Firmware = m.FirmwareVersion
			}
		}
	}
	d.Capabilities["firmware"] = d.probe(ctx, c, root.UpdateService)

	a.Refine(&root, d, systems)
	return d, nil
}

func identity(s rawSystem) SystemIdentity {
	id := SystemIdentity{URI: s.ID, Manufacturer: trimmed(s.Manufacturer), Model: trimmed(s.Model), Serial: trimmed(s.SerialNumber), UUID: trimmed(s.UUID), PowerState: trimmed(s.PowerState)}
	if r, ok := s.Actions["#ComputerSystem.Reset"]; ok {
		id.ResetTypes = append([]string(nil), r.Allowable...)
	}
	return id
}

func trimmed(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil
	}
	return &v
}

func first(ls ...*link) *link {
	for _, l := range ls {
		if l != nil && l.ID != "" {
			return l
		}
	}
	return nil
}

// fatal errors end discovery: the credential or transport is unusable.
func fatal(err error) bool {
	var te *TLSError
	var se *SourceError
	return errors.As(err, &se) || errors.Is(err, ErrAuthFailed) || errors.Is(err, ErrUnreachable) || errors.As(err, &te) ||
		errors.Is(err, ErrOutOfScope) || errors.Is(err, ErrForbiddenAddress) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled)
}

func (d *Discovery) partial(path string, err error) {
	d.Partial = append(d.Partial, PartialError{Path: path, Code: partialCode(err)})
}

// probe GETs a linked resource to confirm the capability is readable.
func (d *Discovery) probe(ctx context.Context, c *Client, l *link) Capability {
	if l == nil || l.ID == "" {
		return Unsupported
	}
	var v map[string]any
	err := c.Get(ctx, l.ID, &v)
	switch {
	case err == nil:
		return Supported
	case errors.Is(err, ErrPermissionDenied):
		d.partial(l.ID, err)
		return PermissionDenied
	default:
		d.partial(l.ID, err)
		return Unknown
	}
}

// members reads a collection, following nextLink within bounds.
func members(ctx context.Context, c *Client, l string) ([]string, error) {
	var out []string
	next := l
	for page := 0; next != "" && page < 8 && len(out) < maxMembers; page++ {
		var col collection
		if err := c.Get(ctx, next, &col); err != nil {
			return out, err
		}
		for _, m := range col.Members {
			if len(out) == maxMembers {
				break
			}
			if _, err := ResolveLink(c.s.base, m.ID); err == nil {
				out = append(out, strings.SplitN(m.ID, "#", 2)[0])
			}
		}
		next = col.NextLink
	}
	return out, nil
}
