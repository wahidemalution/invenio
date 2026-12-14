package redfish

import (
	"context"
	"encoding/json"
	"errors"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Group is a poll group (ADR-0008).
type Group string

const (
	GroupState      Group = "state"
	GroupTelemetry  Group = "telemetry"
	GroupComponents Group = "components"
	GroupEvents     Group = "events"
)

// PollGroups lists every poll group in a stable order.
var PollGroups = []Group{GroupState, GroupTelemetry, GroupComponents, GroupEvents}

// Observation is the normalised result of one group collection (plan 8.5).
// Absent readings produce no Sample; nothing is ever filled in.
type Observation struct {
	Group              Group
	ObservedAt         time.Time
	Completeness       string // complete, partial, failed, unsupported
	CompleteCategories []string
	Errors             []PartialError
	State              *HostState
	Samples            []Sample
	Components         []Component
	Events             []Event
}

type HostState struct {
	Power     string // on, off, powering_on, powering_off, unknown
	PowerRaw  *string
	Health    string // ok, warning, critical, unknown
	HealthRaw *string
}

type Sample struct {
	Key     string // power_consumed_w, current_a, temperature_c, fan_rpm, fan_percent
	Scope   string // "" for the device aggregate, else sensor or fan name
	Role    *string
	Value   *float64
	Unit    string
	Quality string // ok, invalid
	Source  string
}

type Component struct {
	Category    string
	SlotKey     string
	URI         string
	Serial      *string
	PartNumber  *string
	Model       *string
	CapacityMiB *int64
	Health      string
	StateRaw    *string
	Presence    string // present, absent
}

type Event struct {
	LogURI      string
	EntryID     string
	Created     *time.Time
	Severity    string
	SeverityRaw *string
	MessageID   *string
	Message     string
}

const (
	maxString     = 256
	maxURI        = 512
	maxMessage    = 1024
	maxEvents     = 200
	maxChassis    = 4
	maxLogService = 4
)

type rfStatus struct {
	State        *string
	Health       *string
	HealthRollup *string
}

type collector struct {
	c *Client
	o *Observation
}

// Collect reads one group for the system at systemURI. A transport,
// TLS or authentication failure is returned as an error; anything else
// that cannot be read makes the observation partial or failed.
func Collect(ctx context.Context, c *Client, systemURI string, g Group) (*Observation, error) {
	o := &Observation{Group: g, ObservedAt: time.Now().UTC()}
	k := &collector{c: c, o: o}
	var sys struct {
		PowerState *string
		Status     rfStatus
		Links      struct {
			Chassis   []link
			ManagedBy []link
		}
		Memory        *link
		Processors    *link
		Storage       *link
		SimpleStorage *link
		LogServices   *link
	}
	if err := c.Get(ctx, systemURI, &sys); err != nil {
		if fatal(err) {
			return nil, err
		}
		k.fail(systemURI, err)
		o.Completeness = "failed"
		return o, nil
	}
	var err error
	switch g {
	case GroupState:
		o.State = &HostState{Power: powerState(sys.PowerState), PowerRaw: capped(sys.PowerState),
			Health: health(first2(sys.Status.HealthRollup, sys.Status.Health)), HealthRaw: capped(first2(sys.Status.HealthRollup, sys.Status.Health))}
	case GroupTelemetry, GroupComponents:
		ch, missing, cerr := k.chassis(ctx, sys.Links.Chassis)
		switch {
		case cerr != nil:
			err = cerr
		case g == GroupTelemetry:
			err = k.telemetry(ctx, ch, missing)
		default:
			err = k.components(ctx, sys.Memory, sys.Processors, sys.Storage, sys.SimpleStorage, ch, missing)
		}
	case GroupEvents:
		if sys.LogServices != nil && sys.LogServices.ID != "" {
			var ms []string
			if ms, _, err = k.members(ctx, sys.LogServices.ID); err == nil {
				err = k.events(ctx, ms)
			}
			break
		}
		var sel string
		if sel, err = managerSEL(ctx, c, sys.Links.ManagedBy); err != nil {
			if fatal(err) {
				return nil, err
			}
			k.fail("manager log", err)
			err = nil
			break
		}
		if sel == "" {
			o.Completeness = "unsupported"
			return o, nil
		}
		err = k.events(ctx, []string{sel})
	}
	if err != nil {
		return nil, err
	}
	if o.Completeness == "" {
		switch {
		case len(o.Errors) > 0 && len(o.Samples)+len(o.Components)+len(o.Events) == 0 && len(o.CompleteCategories) == 0:
			o.Completeness = "failed"
		case len(o.Errors) > 0:
			o.Completeness = "partial"
		default:
			o.Completeness = "complete"
		}
	}
	return o, nil
}

// get reads one resource. Fatal errors are returned; others are recorded
// and reported as ok=false.
func (k *collector) get(ctx context.Context, path string, v any) (bool, error) {
	if err := k.c.Get(ctx, path, v); err != nil {
		if fatal(err) {
			return false, err
		}
		k.fail(path, err)
		return false, nil
	}
	return true, nil
}

func (k *collector) fail(path string, err error) {
	if len(k.o.Errors) < 32 {
		k.o.Errors = append(k.o.Errors, PartialError{Path: capTo(path, maxURI), Code: partialCode(err)})
	}
}

func (k *collector) members(ctx context.Context, path string) ([]string, bool, error) {
	ms, err := members(ctx, k.c, path)
	if err != nil {
		if fatal(err) {
			return nil, false, err
		}
		k.fail(path, err)
		return ms, false, nil
	}
	return ms, true, nil
}

type chassisRes struct {
	ID                 string `json:"@odata.id"`
	Power              *link
	Thermal            *link
	PowerSubsystem     *link
	ThermalSubsystem   *link
	EnvironmentMetrics *link
}

// chassis follows the system's chassis links (falls back to the only
// chassis of the service). A fatal error ends the poll; other unreadable
// chassis are recorded, skipped and counted in missing, so no category
// that lives under them is reported complete.
func (k *collector) chassis(ctx context.Context, links []link) (out []chassisRes, missing int, err error) {
	var uris []string
	for _, l := range links {
		if l.ID != "" && len(uris) < maxChassis {
			uris = append(uris, l.ID)
		}
	}
	if len(uris) == 0 {
		ms, err := members(ctx, k.c, "/redfish/v1/Chassis")
		switch {
		case err != nil && fatal(err):
			return nil, 0, err
		case err != nil:
			k.fail("/redfish/v1/Chassis", err)
			return nil, 1, nil
		case len(ms) == 1:
			uris = ms
		}
	}
	for _, u := range uris {
		var ch chassisRes
		ok, err := k.get(ctx, u, &ch)
		if err != nil {
			return nil, 0, err
		}
		if !ok {
			missing++
			continue
		}
		ch.ID = u
		out = append(out, ch)
	}
	return out, missing, nil
}

// ---- telemetry ----

type reading = json.RawMessage

func (k *collector) telemetry(ctx context.Context, chassis []chassisRes, missing int) error {
	sawSource := false
	havePower := false
	for _, ch := range chassis {
		if ch.EnvironmentMetrics != nil && ch.EnvironmentMetrics.ID != "" && !havePower {
			sawSource = true
			var em struct {
				PowerWatts *struct {
					DataSourceUri string
					Reading       reading
				}
			}
			ok, err := k.get(ctx, ch.EnvironmentMetrics.ID, &em)
			if err != nil {
				return err
			}
			if ok && em.PowerWatts != nil {
				src := first2s(em.PowerWatts.DataSourceUri, ch.EnvironmentMetrics.ID)
				havePower = k.sample("power_consumed_w", "", nil, em.PowerWatts.Reading, "W", src) || havePower
			}
		}
		if ch.Power != nil && ch.Power.ID != "" && !havePower {
			sawSource = true
			var pw struct {
				PowerControl []struct{ PowerConsumedWatts reading }
			}
			ok, err := k.get(ctx, ch.Power.ID, &pw)
			if err != nil {
				return err
			}
			if ok && len(pw.PowerControl) > 0 {
				havePower = k.sample("power_consumed_w", "", nil, pw.PowerControl[0].PowerConsumedWatts, "W", ch.Power.ID) || havePower
			}
		}
		if ch.ThermalSubsystem != nil && ch.ThermalSubsystem.ID != "" {
			sawSource = true
			if err := k.modernThermal(ctx, ch.ThermalSubsystem.ID); err != nil {
				return err
			}
		} else if ch.Thermal != nil && ch.Thermal.ID != "" {
			sawSource = true
			var th struct {
				Temperatures []struct {
					Name            string
					MemberId        string
					PhysicalContext *string
					ReadingCelsius  reading
				}
				Fans []struct {
					Name         string
					MemberId     string
					Reading      reading
					ReadingUnits *string
				}
			}
			ok, err := k.get(ctx, ch.Thermal.ID, &th)
			if err != nil {
				return err
			}
			if ok {
				for _, t := range th.Temperatures {
					k.sample("temperature_c", first2s(t.Name, t.MemberId), sensorRole(t.PhysicalContext), t.ReadingCelsius, "Cel", ch.Thermal.ID)
				}
				for _, f := range th.Fans {
					key, unit := "fan_rpm", "RPM"
					if f.ReadingUnits != nil && strings.EqualFold(*f.ReadingUnits, "Percent") {
						key, unit = "fan_percent", "%"
					}
					k.sample(key, first2s(f.Name, f.MemberId), nil, f.Reading, unit, ch.Thermal.ID)
				}
			}
		}
	}
	if err := k.inputCurrent(ctx, chassis); err != nil {
		return err
	}
	// "Unsupported" only when every chassis was read and none offers a
	// source; an unreadable chassis leaves the result to the error count.
	if !sawSource && missing == 0 {
		k.o.Completeness = "unsupported"
	}
	return nil
}

func (k *collector) modernThermal(ctx context.Context, path string) error {
	var ts struct {
		Fans           *link
		ThermalMetrics *link
	}
	ok, err := k.get(ctx, path, &ts)
	if err != nil || !ok {
		return err
	}
	if ts.ThermalMetrics != nil && ts.ThermalMetrics.ID != "" {
		var tm struct {
			TemperatureReadingsCelsius []struct {
				DeviceName      string
				DataSourceUri   string
				PhysicalContext *string
				Reading         reading
			}
		}
		ok, err := k.get(ctx, ts.ThermalMetrics.ID, &tm)
		if err != nil {
			return err
		}
		if ok {
			for _, t := range tm.TemperatureReadingsCelsius {
				k.sample("temperature_c", first2s(t.DeviceName, t.DataSourceUri), sensorRole(t.PhysicalContext), t.Reading, "Cel",
					first2s(t.DataSourceUri, ts.ThermalMetrics.ID))
			}
		}
	}
	if ts.Fans != nil && ts.Fans.ID != "" {
		ms, _, err := k.members(ctx, ts.Fans.ID)
		if err != nil {
			return err
		}
		for _, m := range ms {
			var f struct {
				Id           string
				Name         string
				SpeedPercent *struct {
					Reading  reading
					SpeedRPM reading
				}
			}
			ok, err := k.get(ctx, m, &f)
			if err != nil {
				return err
			}
			if ok && f.SpeedPercent != nil {
				name := first2s(f.Name, f.Id)
				k.sample("fan_rpm", name, nil, f.SpeedPercent.SpeedRPM, "RPM", m)
				k.sample("fan_percent", name, nil, f.SpeedPercent.Reading, "%", m)
			}
		}
	}
	return nil
}

// sample adds a reading if one was reported. It returns true when a
// sample (valid or not) was added.
func (k *collector) sample(key, scope string, role *string, raw reading, unit, source string) bool {
	present, v := number(raw)
	if !present {
		return false
	}
	q := "ok"
	if v == nil || !plausible(unit, *v) {
		q = "invalid"
	}
	if key == "temperature_c" && role == nil {
		r := "other"
		role = &r
	}
	k.o.Samples = append(k.o.Samples, Sample{Key: key, Scope: capTo(scope, maxString), Role: role, Value: v, Unit: unit, Quality: q, Source: capTo(source, maxURI)})
	return true
}

// number decodes a Redfish reading: absent or null is not present; a JSON
// number is the value; anything else (e.g. "NaN") is present but unusable.
func number(raw reading) (bool, *float64) {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return false, nil
	}
	var f float64
	if err := json.Unmarshal(raw, &f); err != nil {
		return true, nil
	}
	return true, &f
}

func plausible(unit string, v float64) bool {
	switch unit {
	case "W":
		return v >= 0 && v < 100000
	case "Cel":
		return v > -60 && v < 200
	case "RPM":
		return v >= 0 && v < 100000
	case "A":
		return v >= 0 && v < 1000
	case "%":
		return v >= 0 && v <= 100
	}
	return false
}

// sensorRole uses only the explicit Redfish PhysicalContext: a sensor is
// never treated as inlet because of its name.
func sensorRole(ctx *string) *string {
	r := "other"
	if ctx != nil {
		switch *ctx {
		case "Intake":
			r = "inlet"
		case "Exhaust":
			r = "exhaust"
		case "CPU":
			r = "cpu"
		}
	}
	return &r
}

// ---- components ----

type rfComponent struct {
	ID            string `json:"@odata.id"`
	Id            string
	Name          string
	DeviceLocator string
	Socket        string
	MemberId      string
	SerialNumber  *string
	PartNumber    *string
	Model         *string
	CapacityMiB   *int64
	CapacityBytes *int64
	Status        rfStatus
}

func (k *collector) add(cat, slot, uri string, r rfComponent) {
	if slot == "" || len(uri) > maxURI {
		return
	}
	c := Component{Category: cat, SlotKey: capTo(slot, maxString), URI: uri, Serial: capped(r.SerialNumber), PartNumber: capped(r.PartNumber),
		Model: capped(r.Model), CapacityMiB: r.CapacityMiB, Health: health(r.Status.Health), StateRaw: capped(r.Status.State), Presence: "present"}
	if c.CapacityMiB == nil && r.CapacityBytes != nil && *r.CapacityBytes >= 0 {
		mib := *r.CapacityBytes / (1 << 20)
		c.CapacityMiB = &mib
	}
	if r.Status.State != nil && *r.Status.State == "Absent" {
		c.Presence = "absent"
	}
	k.o.Components = append(k.o.Components, c)
}

func (k *collector) complete(cat string) {
	for _, c := range k.o.CompleteCategories {
		if c == cat {
			return
		}
	}
	k.o.CompleteCategories = append(k.o.CompleteCategories, cat)
}

// collection reads every member of a collection as one category; the
// category is complete only if the list and every member were read.
func (k *collector) collection(ctx context.Context, cat string, l *link, slot func(rfComponent) string) (bool, error) {
	if l == nil || l.ID == "" {
		return false, nil
	}
	ms, ok, err := k.members(ctx, l.ID)
	if err != nil {
		return false, err
	}
	all := ok
	for _, m := range ms {
		var r rfComponent
		got, err := k.get(ctx, m, &r)
		if err != nil {
			return false, err
		}
		if !got {
			all = false
			continue
		}
		k.add(cat, slot(r), m, r)
	}
	return all, nil
}

func (k *collector) components(ctx context.Context, memory, processors, storage, simple *link, chassis []chassisRes, missing int) error {
	ok, err := k.collection(ctx, "memory", memory, func(r rfComponent) string { return first2s(r.DeviceLocator, r.Id) })
	if err != nil {
		return err
	}
	if ok {
		k.complete("memory")
	}
	if ok, err = k.collection(ctx, "processor", processors, func(r rfComponent) string { return first2s(r.Socket, r.Id) }); err != nil {
		return err
	} else if ok {
		k.complete("processor")
	}
	if err := k.storage(ctx, storage, simple); err != nil {
		return err
	}
	psuOK, fanOK := len(chassis) > 0 && missing == 0, len(chassis) > 0 && missing == 0
	sawPSU, sawFan := false, false
	for _, ch := range chassis {
		switch {
		case ch.PowerSubsystem != nil && ch.PowerSubsystem.ID != "":
			sawPSU = true
			var ps struct{ PowerSupplies *link }
			got, err := k.get(ctx, ch.PowerSubsystem.ID, &ps)
			if err != nil {
				return err
			}
			ok := got
			if got {
				if ok, err = k.collection(ctx, "psu", ps.PowerSupplies, func(r rfComponent) string { return first2s(r.Id, r.Name) }); err != nil {
					return err
				}
			}
			psuOK = psuOK && ok
		case ch.Power != nil && ch.Power.ID != "":
			sawPSU = true
			var pw struct{ PowerSupplies []rfComponent }
			got, err := k.get(ctx, ch.Power.ID, &pw)
			if err != nil {
				return err
			}
			psuOK = psuOK && got
			for _, p := range pw.PowerSupplies {
				k.add("psu", first2s(p.MemberId, p.Name), ch.Power.ID, p)
			}
		}
		switch {
		case ch.ThermalSubsystem != nil && ch.ThermalSubsystem.ID != "":
			sawFan = true
			var ts struct{ Fans *link }
			got, err := k.get(ctx, ch.ThermalSubsystem.ID, &ts)
			if err != nil {
				return err
			}
			ok := got
			if got {
				if ok, err = k.collection(ctx, "fan", ts.Fans, func(r rfComponent) string { return first2s(r.Id, r.Name) }); err != nil {
					return err
				}
			}
			fanOK = fanOK && ok
		case ch.Thermal != nil && ch.Thermal.ID != "":
			sawFan = true
			var th struct{ Fans []rfComponent }
			got, err := k.get(ctx, ch.Thermal.ID, &th)
			if err != nil {
				return err
			}
			fanOK = fanOK && got
			for _, f := range th.Fans {
				k.add("fan", first2s(f.MemberId, f.Name), ch.Thermal.ID, f)
			}
		}
	}
	if psuOK && sawPSU {
		k.complete("psu")
	}
	if fanOK && sawFan {
		k.complete("fan")
	}
	return nil
}

func (k *collector) storage(ctx context.Context, storage, simple *link) error {
	if storage != nil && storage.ID != "" {
		ctrls, ok, err := k.members(ctx, storage.ID)
		if err != nil {
			return err
		}
		drivesOK, volumesOK := ok, ok
		for _, cu := range ctrls {
			var ctrl struct {
				Drives  []link
				Volumes *link
			}
			got, err := k.get(ctx, cu, &ctrl)
			if err != nil {
				return err
			}
			if !got {
				drivesOK, volumesOK = false, false
				continue
			}
			for _, d := range ctrl.Drives {
				if d.ID == "" {
					continue
				}
				var r rfComponent
				got, err := k.get(ctx, d.ID, &r)
				if err != nil {
					return err
				}
				if !got {
					drivesOK = false
					continue
				}
				k.add("drive", first2s(r.Id, r.Name), d.ID, r)
			}
			vok, err := k.collection(ctx, "volume", ctrl.Volumes, func(r rfComponent) string { return first2s(r.Id, r.Name) })
			if err != nil {
				return err
			}
			volumesOK = volumesOK && (vok || ctrl.Volumes == nil)
		}
		if drivesOK {
			k.complete("drive")
		}
		if volumesOK {
			k.complete("volume")
		}
		return nil
	}
	if simple != nil && simple.ID != "" {
		ctrls, ok, err := k.members(ctx, simple.ID)
		if err != nil {
			return err
		}
		all := ok
		for _, cu := range ctrls {
			var ss struct {
				Id      string
				Devices []rfComponent
			}
			got, err := k.get(ctx, cu, &ss)
			if err != nil {
				return err
			}
			if !got {
				all = false
				continue
			}
			for _, d := range ss.Devices {
				if d.Name != "" {
					k.add("drive", ss.Id+"/"+d.Name, cu, d)
				}
			}
		}
		if all {
			k.complete("drive")
		}
	}
	return nil
}

// ---- events ----

// managerSEL finds the hardware event log of a BMC that keeps it under the
// manager (a real iDRAC9 does). Other logs there are left alone: the
// lifecycle log records every login, also ours. A manager of several systems
// is refused, since an entry could then be shown on the wrong server.
func managerSEL(ctx context.Context, c *Client, managedBy []link) (string, error) {
	if len(managedBy) != 1 || managedBy[0].ID == "" {
		return "", nil
	}
	var m struct {
		LogServices *link
		Links       struct{ ManagerForServers []link }
	}
	if err := c.Get(ctx, managedBy[0].ID, &m); err != nil {
		return "", err
	}
	if m.LogServices == nil || m.LogServices.ID == "" || len(m.Links.ManagerForServers) > 1 {
		return "", nil
	}
	services, err := members(ctx, c, m.LogServices.ID)
	if err != nil {
		return "", err
	}
	for _, s := range services {
		if name := strings.TrimSuffix(s, "/"); strings.EqualFold(name[strings.LastIndex(name, "/")+1:], "sel") {
			return s, nil
		}
	}
	return "", nil
}

func (k *collector) events(ctx context.Context, ms []string) error {
	if len(ms) > maxLogService {
		ms = ms[:maxLogService]
	}
	for _, m := range ms {
		var svc struct{ Entries *link }
		got, err := k.get(ctx, m, &svc)
		if err != nil {
			return err
		}
		if !got || svc.Entries == nil || svc.Entries.ID == "" {
			continue
		}
		if err := k.entries(ctx, m, svc.Entries.ID); err != nil {
			return err
		}
	}
	return nil
}

type rfEntry struct {
	ID        string `json:"@odata.id"`
	Id        string
	Created   *string
	Severity  *string
	MessageId *string
	Message   string
}

func (k *collector) entries(ctx context.Context, logURI, path string) error {
	var all []rfEntry
	next := path
	for page := 0; next != "" && page < 8; page++ {
		var col struct {
			Members  []rfEntry
			NextLink string `json:"Members@odata.nextLink"`
		}
		got, err := k.get(ctx, next, &col)
		if err != nil {
			return err
		}
		if !got {
			break
		}
		all = append(all, col.Members...)
		next = col.NextLink
	}
	// Logs differ in order (Dell lists the newest first), so order by
	// creation time, then numeric id, before keeping the newest entries.
	sortEntries(all)
	if len(all) > maxEvents {
		all = all[len(all)-maxEvents:]
	}
	for _, e := range all {
		if e.Id == "" && e.ID != "" {
			// Members given only as links: read each (bounded above).
			got, err := k.get(ctx, strings.SplitN(e.ID, "#", 2)[0], &e)
			if err != nil {
				return err
			}
			if !got {
				continue
			}
		}
		id := first2s(e.Id, e.ID)
		if id == "" {
			continue
		}
		ev := Event{LogURI: capTo(logURI, maxURI), EntryID: capTo(id, maxString), Severity: health(e.Severity), SeverityRaw: capped(e.Severity),
			MessageID: capped(e.MessageId), Message: capTo(e.Message, maxMessage)}
		if e.Created != nil {
			if t, err := time.Parse(time.RFC3339, *e.Created); err == nil {
				t = t.UTC()
				ev.Created = &t
			}
		}
		k.o.Events = append(k.o.Events, ev)
	}
	return nil
}

// ---- normalisation helpers ----

func powerState(p *string) string {
	if p == nil {
		return "unknown"
	}
	switch *p {
	case "On":
		return "on"
	case "Off":
		return "off"
	case "PoweringOn":
		return "powering_on"
	case "PoweringOff":
		return "powering_off"
	}
	return "unknown"
}

func health(h *string) string {
	if h == nil {
		return "unknown"
	}
	switch *h {
	case "OK":
		return "ok"
	case "Warning":
		return "warning"
	case "Critical":
		return "critical"
	}
	return "unknown"
}

func first2(a, b *string) *string {
	if a != nil && *a != "" {
		return a
	}
	return b
}

func first2s(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func capped(p *string) *string {
	p = trimmed(p)
	if p == nil {
		return nil
	}
	v := capTo(*p, maxString)
	return &v
}

// capTo shortens s to at most n bytes on a rune boundary.
func capTo(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

func partialCode(err error) string {
	switch {
	case errors.Is(err, ErrPermissionDenied):
		return "permission_denied"
	case errors.Is(err, ErrNotFound):
		return "not_found"
	case errors.Is(err, ErrBadLink):
		return "bad_link"
	case errors.Is(err, ErrBodyTooLarge):
		return "body_too_large"
	}
	return "protocol"
}

// sortEntries orders log entries oldest first: by Created when both have
// one, otherwise by numeric Id when both have one; entries without either
// keep their relative order ahead of those that have them.
func sortEntries(all []rfEntry) {
	type key struct {
		created time.Time
		hasT    bool
		num     uint64
		hasN    bool
	}
	keys := make(map[*rfEntry]key, len(all))
	for i := range all {
		e := &all[i]
		var k key
		if e.Created != nil {
			if t, err := time.Parse(time.RFC3339, *e.Created); err == nil {
				k.created, k.hasT = t, true
			}
		}
		if n, err := strconv.ParseUint(first2s(e.Id, path.Base(e.ID)), 10, 64); err == nil {
			k.num, k.hasN = n, true
		}
		keys[e] = k
	}
	idx := make([]int, len(all))
	for i := range idx {
		idx[i] = i
	}
	sort.SliceStable(idx, func(a, b int) bool {
		ka, kb := keys[&all[idx[a]]], keys[&all[idx[b]]]
		if ka.hasT != kb.hasT {
			return !ka.hasT
		}
		if ka.hasT && !ka.created.Equal(kb.created) {
			return ka.created.Before(kb.created)
		}
		if ka.hasN != kb.hasN {
			return !ka.hasN
		}
		return ka.hasN && ka.num < kb.num
	})
	sorted := make([]rfEntry, len(all))
	for i, j := range idx {
		sorted[i] = all[j]
	}
	copy(all, sorted)
}
