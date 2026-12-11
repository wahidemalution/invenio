package redfish

import "strings"

// genericAdapter uses standard Redfish fields only.
type genericAdapter struct{}

func (genericAdapter) Name() string                                 { return "generic" }
func (genericAdapter) Revision() int                                { return 1 }
func (genericAdapter) Matches(*ServiceRoot) bool                    { return true }
func (genericAdapter) Refine(*ServiceRoot, *Discovery, []rawSystem) {}

// dellAdapter covers iDRAC 8 (legacy Power/Thermal) and iDRAC 9
// (PowerSubsystem/ThermalSubsystem); the layout difference is handled by
// the standard link fallbacks. Documented OEM mapping: the Dell service tag
// is ComputerSystem.SKU, also exposed as ServiceRoot.Oem.Dell.ServiceTag.
type dellAdapter struct{}

func (dellAdapter) Name() string  { return "dell" }
func (dellAdapter) Revision() int { return 1 }

func (dellAdapter) Matches(r *ServiceRoot) bool {
	if _, ok := r.Oem["Dell"]; ok {
		return true
	}
	return r.Vendor != nil && strings.EqualFold(strings.TrimSpace(*r.Vendor), "Dell")
}

func (dellAdapter) Refine(r *ServiceRoot, d *Discovery, systems []rawSystem) {
	if d.Vendor == nil {
		v := "Dell"
		d.Vendor = &v
	}
	var rootTag *string
	if dell, ok := r.Oem["Dell"]; ok {
		if s, ok := dell["ServiceTag"].(string); ok {
			rootTag = trimmed(&s)
		}
	}
	for i := range d.Systems {
		if i < len(systems) && trimmed(systems[i].SKU) != nil {
			d.Systems[i].ServiceTag = trimmed(systems[i].SKU)
		} else if len(d.Systems) == 1 {
			d.Systems[i].ServiceTag = rootTag
		}
	}
}
