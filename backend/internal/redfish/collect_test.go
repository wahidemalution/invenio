package redfish_test

import (
	"context"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"invenio/backend/internal/redfish"
	"invenio/backend/internal/redfish/mock"
)

const (
	genericSys = "/redfish/v1/Systems/1"
	dellSys    = "/redfish/v1/Systems/System.Embedded.1"
)

func collect(t *testing.T, s *mock.Server, sys string, g redfish.Group) *redfish.Observation {
	t.Helper()
	c, _ := clientFor(t, s, redfish.NewSessions(), "u", testPassword)
	o, err := redfish.Collect(context.Background(), c, sys, g)
	if err != nil {
		t.Fatalf("collect %s: %v", g, err)
	}
	return o
}

func newMock(t *testing.T, fixture string, opts ...mock.Options) *mock.Server {
	return mock.New(t, fixture, mock.Creds{Username: "u", Password: testPassword}, opts...)
}

func TestCollectStateGenericAndLegacy(t *testing.T) {
	for _, c := range []struct{ fixture, sys string }{{"generic", genericSys}, {"dell-idrac8", dellSys}, {"dell-idrac9", dellSys}} {
		o := collect(t, newMock(t, c.fixture), c.sys, redfish.GroupState)
		if o.Completeness != "complete" || o.State == nil || o.State.Power != "on" || o.State.Health != "ok" {
			t.Fatalf("%s: %+v %+v", c.fixture, o, o.State)
		}
	}
	s := newMock(t, "generic")
	sys := s.Resource(genericSys)
	sys["PowerState"] = "PoweringOn"
	sys["Status"] = map[string]any{"State": "Enabled", "HealthRollup": "Critical", "Health": "OK"}
	s.Set(genericSys, sys)
	o := collect(t, s, genericSys, redfish.GroupState)
	if o.State.Power != "powering_on" || *o.State.PowerRaw != "PoweringOn" || o.State.Health != "critical" {
		t.Fatalf("%+v", o.State)
	}
	sys["PowerState"] = "Paused"
	s.Set(genericSys, sys)
	if o := collect(t, s, genericSys, redfish.GroupState); o.State.Power != "unknown" || *o.State.PowerRaw != "Paused" {
		t.Fatalf("unknown power: %+v", o.State)
	}
}

func sample(o *redfish.Observation, key, scope string) *redfish.Sample {
	for i := range o.Samples {
		if o.Samples[i].Key == key && o.Samples[i].Scope == scope {
			return &o.Samples[i]
		}
	}
	return nil
}

func TestTelemetryModernAndLegacy(t *testing.T) {
	for _, c := range []struct{ fixture, sys string }{{"generic", genericSys}, {"dell-idrac8", dellSys}} {
		o := collect(t, newMock(t, c.fixture), c.sys, redfish.GroupTelemetry)
		p := sample(o, "power_consumed_w", "")
		in := sample(o, "temperature_c", "System Board Inlet Temp")
		cpu := sample(o, "temperature_c", "CPU1 Temp")
		fan := sample(o, "fan_rpm", "Fan 1")
		if p == nil || *p.Value != 212 || p.Unit != "W" || in == nil || *in.Role != "inlet" || *in.Value != 23 ||
			cpu == nil || *cpu.Role != "cpu" || fan == nil || *fan.Value != 4200 || o.Completeness != "complete" {
			t.Fatalf("%s: %+v", c.fixture, o.Samples)
		}
	}
	if o := collect(t, newMock(t, "generic"), genericSys, redfish.GroupTelemetry); sample(o, "fan_percent", "Fan 1") == nil {
		t.Fatal("modern fan percent missing")
	}
}

// Review Focus 4 / T33: missing gives no sample, explicit zero is kept,
// impossible or non-numeric values are flagged, never corrected.
func TestTelemetryNullZeroInvalid(t *testing.T) {
	s := newMock(t, "dell-idrac8")
	pw := s.Resource("/redfish/v1/Chassis/System.Embedded.1/Power")
	pw["PowerControl"] = []any{map[string]any{"PowerConsumedWatts": 0}}
	s.Set("/redfish/v1/Chassis/System.Embedded.1/Power", pw)
	th := s.Resource("/redfish/v1/Chassis/System.Embedded.1/Thermal")
	th["Fans"] = []any{
		map[string]any{"MemberId": "0", "Name": "Fan 1", "ReadingUnits": "RPM", "Reading": nil},
		map[string]any{"MemberId": "1", "Name": "Fan 2", "ReadingUnits": "RPM", "Reading": -5},
		map[string]any{"MemberId": "2", "Name": "Fan 3", "ReadingUnits": "RPM", "Reading": "NaN"},
	}
	th["Temperatures"] = []any{map[string]any{"MemberId": "0", "Name": "Ambient", "ReadingCelsius": 25}}
	s.Set("/redfish/v1/Chassis/System.Embedded.1/Thermal", th)
	o := collect(t, s, dellSys, redfish.GroupTelemetry)
	if p := sample(o, "power_consumed_w", ""); p == nil || p.Value == nil || *p.Value != 0 || p.Quality != "ok" {
		t.Fatalf("explicit zero: %+v", p)
	}
	if sample(o, "fan_rpm", "Fan 1") != nil {
		t.Fatal("missing reading produced a sample")
	}
	if f := sample(o, "fan_rpm", "Fan 2"); f == nil || f.Quality != "invalid" || *f.Value != -5 {
		t.Fatalf("negative rpm: %+v", f)
	}
	if f := sample(o, "fan_rpm", "Fan 3"); f == nil || f.Quality != "invalid" || f.Value != nil {
		t.Fatalf("NaN: %+v", f)
	}
	if a := sample(o, "temperature_c", "Ambient"); a == nil || a.Role == nil || *a.Role != "other" {
		t.Fatalf("a sensor without PhysicalContext is never inlet: %+v", a)
	}
	for _, x := range o.Samples {
		if x.Value != nil && (math.IsNaN(*x.Value) || math.IsInf(*x.Value, 0)) {
			t.Fatalf("non-finite value stored: %+v", x)
		}
	}
}

func comps(o *redfish.Observation, cat string) []redfish.Component {
	var out []redfish.Component
	for _, c := range o.Components {
		if c.Category == cat {
			out = append(out, c)
		}
	}
	return out
}

func TestComponentsModernAndLegacy(t *testing.T) {
	s := newMock(t, "dell-idrac9")
	v := "/redfish/v1/Systems/System.Embedded.1/Storage/RAID.Integrated.1/Volumes/Disk.Virtual.0"
	vol := s.Resource(v)
	vol["Status"] = map[string]any{"State": "Enabled", "Health": "Warning", "HealthRollup": "Warning"}
	s.Set(v, vol)
	d := "/redfish/v1/Systems/System.Embedded.1/Storage/RAID.Integrated.1/Drives/Disk.Bay.1"
	drv := s.Resource(d)
	drv["Status"] = map[string]any{"State": "Enabled", "Health": "Critical"}
	s.Set(d, drv)
	o := collect(t, s, dellSys, redfish.GroupComponents)
	want := map[string]int{"memory": 2, "processor": 2, "psu": 2, "fan": 2, "drive": 2, "volume": 1}
	for cat, n := range want {
		if got := len(comps(o, cat)); got != n {
			t.Errorf("%s: %d, want %d", cat, got, n)
		}
	}
	if o.Completeness != "complete" || len(o.CompleteCategories) != 6 {
		t.Fatalf("completeness %s %v", o.Completeness, o.CompleteCategories)
	}
	m := comps(o, "memory")[0]
	if m.SlotKey != "DIMM_A1" || *m.CapacityMiB != 32768 || *m.Serial == "" || m.Health != "ok" || m.Presence != "present" {
		t.Fatalf("dimm %+v", m)
	}
	if comps(o, "drive")[1].Health != "critical" || comps(o, "volume")[0].Health != "warning" {
		t.Fatal("drive and volume health must stay separate")
	}

	o = collect(t, newMock(t, "dell-idrac8"), dellSys, redfish.GroupComponents)
	if len(comps(o, "psu")) != 2 || len(comps(o, "fan")) != 2 || len(comps(o, "drive")) != 2 || len(comps(o, "volume")) != 0 {
		t.Fatalf("legacy: %+v", o.Components)
	}
	if p := comps(o, "psu")[0]; p.SlotKey != "0" || !strings.HasSuffix(p.URI, "/Power") {
		t.Fatalf("legacy psu %+v", p)
	}
}

// Review Focus 2 / T27: a category that cannot be read is not complete and
// contributes nothing; the others still are.
func TestComponentsPartial(t *testing.T) {
	s := newMock(t, "generic", mock.Options{Forbidden: []string{genericSys + "/Memory"}})
	o := collect(t, s, genericSys, redfish.GroupComponents)
	if o.Completeness != "partial" || len(comps(o, "memory")) != 0 || len(comps(o, "processor")) != 2 {
		t.Fatalf("%s %+v", o.Completeness, o.Components)
	}
	for _, c := range o.CompleteCategories {
		if c == "memory" {
			t.Fatal("memory marked complete")
		}
	}
	// One member failing makes its category incomplete too.
	s = newMock(t, "generic")
	s.Delete(genericSys + "/Memory/DIMM_A2")
	o = collect(t, s, genericSys, redfish.GroupComponents)
	for _, c := range o.CompleteCategories {
		if c == "memory" {
			t.Fatal("memory with an unreadable member marked complete")
		}
	}
	if len(comps(o, "memory")) != 1 {
		t.Fatalf("readable member kept: %+v", comps(o, "memory"))
	}
}

func TestEventsAndUnsupported(t *testing.T) {
	o := collect(t, newMock(t, "dell-idrac9"), dellSys, redfish.GroupEvents)
	if len(o.Events) != 3 || o.Completeness != "complete" {
		t.Fatalf("%+v", o)
	}
	e := o.Events[2]
	if e.EntryID != "3" || e.Severity != "critical" || *e.MessageID != "MEM0001" || e.Created == nil || e.LogURI == "" {
		t.Fatalf("%+v", e)
	}
	if o := collect(t, newMock(t, "generic"), genericSys, redfish.GroupEvents); o.Completeness != "unsupported" || len(o.Events) != 0 {
		t.Fatalf("generic has no logs: %+v", o)
	}
	s := newMock(t, "dell-idrac9")
	ep := dellSys + "/LogServices/SEL/Entries"
	col := s.Resource(ep)
	col["Members"] = []any{map[string]any{"Id": "9", "Severity": "OK", "Message": strings.Repeat("x", 5000)}}
	s.Set(ep, col)
	o = collect(t, s, dellSys, redfish.GroupEvents)
	if len(o.Events) != 1 || len(o.Events[0].Message) != 1024 || o.Events[0].Created != nil {
		t.Fatalf("cap and missing time: %d %+v", len(o.Events[0].Message), o.Events[0].Created)
	}
}

// A real iDRAC9 (7.00.00.184) keeps its logs under the manager, not under
// the system. Only the hardware log is read: the lifecycle log holds every
// login, also our own.
func selUnderManager(r map[string]map[string]any) {
	const mgr = "/redfish/v1/Managers/iDRAC.Embedded.1"
	sys := r[dellSys]
	delete(sys, "LogServices")
	links, _ := sys["Links"].(map[string]any)
	if links == nil {
		links = map[string]any{}
	}
	links["ManagedBy"] = []any{map[string]any{"@odata.id": mgr}}
	sys["Links"] = links
	ls := mgr + "/LogServices"
	if r[mgr] == nil {
		r[mgr] = map[string]any{"@odata.id": mgr}
	}
	r[mgr]["LogServices"] = map[string]any{"@odata.id": ls}
	r[ls] = map[string]any{"@odata.id": ls, "Members": []any{map[string]any{"@odata.id": ls + "/Lclog"}, map[string]any{"@odata.id": ls + "/Sel"}}}
	for name, id := range map[string]string{"Lclog": "900", "Sel": "7"} {
		r[ls+"/"+name] = map[string]any{"Entries": map[string]any{"@odata.id": ls + "/" + name + "/Entries"}}
		r[ls+"/"+name+"/Entries"] = map[string]any{"Members": []any{map[string]any{"Id": id, "Severity": "Critical", "Message": name, "Created": "2026-12-01T00:00:00Z"}}}
	}
}

func TestEventsFromManagerHardwareLog(t *testing.T) {
	s := newMock(t, "dell-idrac9", mock.Options{Transform: selUnderManager})
	o := collect(t, s, dellSys, redfish.GroupEvents)
	if o.Completeness != "complete" || len(o.Events) != 1 || o.Events[0].EntryID != "7" || o.Events[0].Message != "Sel" {
		t.Fatalf("%s %+v", o.Completeness, o.Events)
	}
	c, _ := clientFor(t, s, redfish.NewSessions(), "u", testPassword)
	d, err := redfish.Discover(context.Background(), c)
	if err != nil || d.Capabilities["logs"] != redfish.Supported {
		t.Fatalf("logs capability: %v %v", d, err)
	}
}

// A manager of several systems has one log for all of them: an entry could
// be shown on the wrong server, so it is not used.
func TestSharedManagerLogIsNotUsed(t *testing.T) {
	s := newMock(t, "dell-idrac9", mock.Options{Transform: func(r map[string]map[string]any) {
		selUnderManager(r)
		r["/redfish/v1/Managers/iDRAC.Embedded.1"]["Links"] = map[string]any{"ManagerForServers": []any{map[string]any{"@odata.id": dellSys}, map[string]any{"@odata.id": "/redfish/v1/Systems/Other"}}}
	}})
	if o := collect(t, s, dellSys, redfish.GroupEvents); o.Completeness != "unsupported" || len(o.Events) != 0 {
		t.Fatalf("%s %+v", o.Completeness, o.Events)
	}
}

func TestCollectStringCaps(t *testing.T) {
	s := newMock(t, "generic")
	p := genericSys + "/Processors/CPU1"
	cpu := s.Resource(p)
	cpu["Model"] = strings.Repeat("M", 300)
	s.Set(p, cpu)
	o := collect(t, s, genericSys, redfish.GroupComponents)
	if m := comps(o, "processor")[0].Model; m == nil || len(*m) != 256 {
		t.Fatalf("model not capped")
	}
}

const dellChassis = "/redfish/v1/Chassis/System.Embedded.1"

// Review #2: a BMC that stops answering while the chassis is read is a
// failed poll, not a fresh "unsupported" telemetry success.
func TestTelemetryChassisUnreachableIsError(t *testing.T) {
	s := newMock(t, "dell-idrac9", mock.Options{Unreachable: []string{dellChassis}})
	c, _ := clientFor(t, s, redfish.NewSessions(), "u", testPassword)
	if o, err := redfish.Collect(context.Background(), c, dellSys, redfish.GroupTelemetry); err == nil {
		t.Fatalf("want fatal error, got %s %+v", o.Completeness, o.Errors)
	}
	if _, err := redfish.Collect(context.Background(), c, dellSys, redfish.GroupComponents); err == nil {
		t.Fatal("components: want fatal error")
	}
}

func TestTelemetryChassisUnreadableIsFailed(t *testing.T) {
	s := newMock(t, "dell-idrac9", mock.Options{Forbidden: []string{dellChassis}})
	if o := collect(t, s, dellSys, redfish.GroupTelemetry); o.Completeness != "failed" {
		t.Fatalf("completeness %s, want failed", o.Completeness)
	}
}

// Review #3: with two linked chassis and one unreadable, its PSUs and fans
// were not observed, so neither category is complete.
func TestComponentsUnreadableSecondChassisNotComplete(t *testing.T) {
	const second = "/redfish/v1/Chassis/Enclosure.1"
	s := newMock(t, "dell-idrac9", mock.Options{Forbidden: []string{second}, Transform: func(r map[string]map[string]any) {
		sys := r[dellSys]
		sys["Links"] = map[string]any{"Chassis": []any{map[string]any{"@odata.id": dellChassis}, map[string]any{"@odata.id": second}}}
		r[second] = map[string]any{"@odata.id": second}
	}})
	o := collect(t, s, dellSys, redfish.GroupComponents)
	for _, c := range o.CompleteCategories {
		if c == "psu" || c == "fan" {
			t.Fatalf("%s marked complete with an unreadable chassis", c)
		}
	}
	if o.Completeness != "partial" || len(comps(o, "psu")) != 2 {
		t.Fatalf("%s psu=%d", o.Completeness, len(comps(o, "psu")))
	}
}

// Review #4: Dell logs list the newest entry first. Above 200 entries the
// newest ones must be kept, not the oldest.
func TestEventsNewestKeptWhenLogNewestFirst(t *testing.T) {
	s := newMock(t, "dell-idrac9")
	ep := dellSys + "/LogServices/SEL/Entries"
	col := s.Resource(ep)
	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var ms []any
	for i := 250; i >= 1; i-- { // newest first
		ms = append(ms, map[string]any{"Id": strconv.Itoa(i), "Severity": "OK", "Message": "m",
			"Created": base.Add(time.Duration(i) * time.Minute).Format(time.RFC3339)})
	}
	col["Members"] = ms
	s.Set(ep, col)
	o := collect(t, s, dellSys, redfish.GroupEvents)
	ids := map[string]bool{}
	for _, e := range o.Events {
		ids[e.EntryID] = true
	}
	if len(o.Events) != 200 || !ids["250"] || ids["1"] || ids["50"] {
		t.Fatalf("kept %d events; newest present=%v oldest present=%v", len(o.Events), ids["250"], ids["1"])
	}
}

// ADR-0011: per-supply input current and the server total, from the Dell
// sensor (iDRAC9) or the standard metrics; nothing is derived from watts.
func TestInputCurrent(t *testing.T) {
	for _, c := range []struct {
		fixture, sys, ps1, ps2 string
		one, two, total        float64
	}{
		{"dell-idrac9", dellSys, "PS1 Current 1", "PS2 Current 2", 0.5, 0.4, 0.9},
		{"generic", genericSys, "PSU 1", "PSU 2", 0.46, 0.46, 0.92},
	} {
		o := collect(t, newMock(t, c.fixture), c.sys, redfish.GroupTelemetry)
		for scope, want := range map[string]float64{c.ps1: c.one, c.ps2: c.two, "": c.total} {
			if s := sample(o, "current_a", scope); s == nil || s.Value == nil || *s.Value != want || s.Unit != "A" || s.Quality != "ok" {
				t.Errorf("%s %q: %+v, want %v A", c.fixture, scope, s, want)
			}
		}
		if p := sample(o, "power_consumed_w", ""); p == nil || *p.Value != 212 || o.Completeness != "complete" {
			t.Errorf("%s: watts %+v, %s", c.fixture, p, o.Completeness)
		}
	}
	o := collect(t, newMock(t, "dell-idrac8"), dellSys, redfish.GroupTelemetry)
	for _, s := range o.Samples {
		if s.Key == "current_a" || (s.Value != nil && *s.Value == 900) {
			t.Errorf("iDRAC8 reports no current and 900 W is a rating: %+v", s)
		}
	}
	if o.Completeness != "complete" {
		t.Errorf("a BMC without current sensors is complete, got %s", o.Completeness)
	}
}

func TestInputCurrentPartial(t *testing.T) {
	const ps2 = "/redfish/v1/Systems/System.Embedded.1/Oem/Dell/DellPSNumericSensors/iDRAC.Embedded.1_0x23_PS2Current2"
	for name, change := range map[string]func(m map[string]any){
		"no reading": func(m map[string]any) { m["CurrentReading"] = nil },
		"no scale":   func(m map[string]any) { delete(m, "UnitModifier") },
		"not ampere": func(m map[string]any) { m["ReadingUnits"] = "Watts" },
		"impossible": func(m map[string]any) { m["CurrentReading"] = -3 },
	} {
		s := newMock(t, "dell-idrac9")
		r := s.Resource(ps2)
		change(r)
		s.Set(ps2, r)
		o := collect(t, s, dellSys, redfish.GroupTelemetry)
		if one := sample(o, "current_a", "PS1 Current 1"); one == nil || *one.Value != 0.5 {
			t.Errorf("%s: the other supply is lost: %+v", name, one)
		}
		if two := sample(o, "current_a", "PS2 Current 2"); two != nil && two.Quality == "ok" {
			t.Errorf("%s: stored %+v", name, two)
		}
		if tot := sample(o, "current_a", ""); tot != nil {
			t.Errorf("%s: a partial sum looks like the server total: %+v", name, tot)
		}
	}
	// An empty bay is not a missing reading.
	s := newMock(t, "dell-idrac9")
	const power = "/redfish/v1/Chassis/System.Embedded.1/Power"
	p := s.Resource(power)
	p["PowerSupplies"].([]any)[1].(map[string]any)["Status"] = map[string]any{"State": "Absent"}
	s.Set(power, p)
	if tot := sample(collect(t, s, dellSys, redfish.GroupTelemetry), "current_a", ""); tot == nil || *tot.Value != 0.5 {
		t.Errorf("one installed supply: %+v", tot)
	}
}
