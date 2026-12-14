package redfish

import (
	"context"
	"math"
)

// maxSupplies bounds the extra requests of one poll.
const maxSupplies = 8

type dellSupply struct {
	MemberId string
	Name     string
	Status   rfStatus
	Oem      struct {
		Dell struct {
			DellPowerSupply struct {
				Links struct {
					DellPSNumericSensorCollection []link
				}
			}
		}
	}
}

// inputCurrent records the measured input current of each power supply, and
// the server total when every installed supply was read (ADR-0011). It is
// never derived from watts.
func (k *collector) inputCurrent(ctx context.Context, chassis []chassisRes) error {
	total, read, installed := 0.0, 0, 0
	source := ""
	note := func(ok bool, v float64, src string) {
		installed++
		if ok {
			read++
			total += v
			source = src
		}
	}
	for _, ch := range chassis {
		before := installed
		if ch.Power != nil && ch.Power.ID != "" {
			var pw struct{ PowerSupplies []dellSupply }
			ok, err := k.get(ctx, ch.Power.ID, &pw)
			if err != nil {
				return err
			}
			if ok {
				if err := k.dellCurrent(ctx, pw.PowerSupplies, note); err != nil {
					return err
				}
			}
		}
		if installed == before && ch.PowerSubsystem != nil && ch.PowerSubsystem.ID != "" {
			if err := k.standardCurrent(ctx, ch.PowerSubsystem.ID, note); err != nil {
				return err
			}
		}
	}
	if installed > 0 && read == installed {
		v := math.Round(total*1000) / 1000
		k.o.Samples = append(k.o.Samples, Sample{Key: "current_a", Value: &v, Unit: "A", Quality: "ok", Source: capTo(source, maxURI)})
	}
	return nil
}

// dellCurrent follows the OEM sensor link of each supply. A BMC that links no
// sensor at all has no current readings; nothing is noted then.
func (k *collector) dellCurrent(ctx context.Context, supplies []dellSupply, note func(bool, float64, string)) error {
	linked := false
	for _, s := range supplies {
		linked = linked || len(s.Oem.Dell.DellPowerSupply.Links.DellPSNumericSensorCollection) > 0
	}
	if !linked || len(supplies) > maxSupplies {
		return nil
	}
	for _, s := range supplies {
		if s.Status.State != nil && *s.Status.State == "Absent" {
			continue
		}
		ok, v, uri := false, 0.0, ""
		for _, l := range s.Oem.Dell.DellPowerSupply.Links.DellPSNumericSensorCollection {
			var sensor struct {
				ElementName    string
				CurrentReading reading
				UnitModifier   *int
				ReadingUnits   string
			}
			got, err := k.get(ctx, l.ID, &sensor)
			if err != nil {
				return err
			}
			// Without unit and scale the number means nothing.
			if !got || sensor.ReadingUnits != "Amps" || sensor.UnitModifier == nil || *sensor.UnitModifier < -6 || *sensor.UnitModifier > 3 {
				continue
			}
			ok, v = k.current(first2s(sensor.ElementName, s.Name), sensor.CurrentReading, *sensor.UnitModifier, l.ID)
			uri = l.ID
			break
		}
		note(ok, v, uri)
	}
	return nil
}

// standardCurrent reads PowerSupplyMetrics.InputCurrentAmps.
func (k *collector) standardCurrent(ctx context.Context, path string, note func(bool, float64, string)) error {
	var ps struct{ PowerSupplies *link }
	if ok, err := k.get(ctx, path, &ps); err != nil || !ok || ps.PowerSupplies == nil || ps.PowerSupplies.ID == "" {
		return err
	}
	uris, ok, err := k.members(ctx, ps.PowerSupplies.ID)
	if err != nil || !ok || len(uris) > maxSupplies {
		return err
	}
	for _, u := range uris {
		var s struct {
			Id      string
			Name    string
			Status  rfStatus
			Metrics *link
		}
		got, err := k.get(ctx, u, &s)
		if err != nil {
			return err
		}
		if got && s.Status.State != nil && *s.Status.State == "Absent" {
			continue
		}
		ok, v, src := false, 0.0, ""
		if got && s.Metrics != nil && s.Metrics.ID != "" {
			var m struct{ InputCurrentAmps *struct{ Reading reading } }
			read, err := k.get(ctx, s.Metrics.ID, &m)
			if err != nil {
				return err
			}
			if read && m.InputCurrentAmps != nil {
				ok, v = k.current(first2s(s.Name, s.Id), m.InputCurrentAmps.Reading, 0, s.Metrics.ID)
				src = s.Metrics.ID
			}
		}
		note(ok, v, src)
	}
	return nil
}

// current stores one supply's reading scaled by 10^modifier and reports
// whether it is usable for the total.
func (k *collector) current(scope string, raw reading, modifier int, source string) (bool, float64) {
	present, v := number(raw)
	if !present || scope == "" {
		return false, 0
	}
	s := Sample{Key: "current_a", Scope: capTo(scope, maxString), Unit: "A", Quality: "invalid", Source: capTo(source, maxURI)}
	if v != nil {
		// Dividing keeps 6 tenths at 0.6; multiplying by 0.1 does not.
		if modifier < 0 {
			*v /= math.Pow10(-modifier)
		} else {
			*v *= math.Pow10(modifier)
		}
		s.Value = v
		if plausible("A", *v) {
			s.Quality = "ok"
		}
	}
	k.o.Samples = append(k.o.Samples, s)
	if s.Quality != "ok" {
		return false, 0
	}
	return true, *v
}
