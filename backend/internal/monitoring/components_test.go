package monitoring

import (
	"testing"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish"
)

func s(v string) *string { return &v }

func obsComp(cat, slot, serial, health string) redfish.Component {
	return redfish.Component{Category: cat, SlotKey: slot, URI: "/x/" + slot, Serial: s(serial), Health: health, Presence: "present"}
}

func stored(cat, slot, serial, health string) StoredComponent {
	return StoredComponent{ID: uuid.New(), Category: cat, SlotKey: slot, URI: "/x/" + slot, Serial: s(serial), Health: health, Presence: "present"}
}

func kinds(p Plan) map[string]string {
	out := map[string]string{}
	for _, op := range p.Ops {
		if op.Change != "" {
			out[op.Row.SlotKey+"/"+op.Action] = op.Change
		}
	}
	return out
}

func find(p Plan, slot, action string) *Op {
	for i := range p.Ops {
		if p.Ops[i].Row.SlotKey == slot && p.Ops[i].Action == action {
			return &p.Ops[i]
		}
	}
	return nil
}

func TestReconcile(t *testing.T) {
	all := []string{"memory", "drive", "volume"}
	t.Run("first inventory appears", func(t *testing.T) {
		p := Reconcile(nil, []redfish.Component{obsComp("memory", "DIMM_A1", "S1", "ok"), obsComp("memory", "DIMM_A2", "S2", "ok")}, all, 2)
		if k := kinds(p); k["DIMM_A1/insert"] != "appeared" || k["DIMM_A2/insert"] != "appeared" || len(p.Ops) != 2 {
			t.Fatalf("%+v", p.Ops)
		}
	})
	t.Run("health change with evidence", func(t *testing.T) {
		prev := []StoredComponent{stored("memory", "DIMM_A1", "S1", "ok")}
		o := obsComp("memory", "DIMM_A1", "S1", "critical")
		o.StateRaw = s("Enabled")
		p := Reconcile(prev, []redfish.Component{o}, all, 2)
		op := find(p, "DIMM_A1", "update")
		if op == nil || op.Change != "health_changed" || op.Before["health"] != "ok" || op.After["health"] != "critical" || op.After["uri"] != "/x/DIMM_A1" || op.Row.ID != prev[0].ID {
			t.Fatalf("%+v", op)
		}
	})
	t.Run("omitted in partial run changes nothing", func(t *testing.T) {
		prev := []StoredComponent{stored("memory", "DIMM_A1", "S1", "ok")}
		p := Reconcile(prev, nil, []string{"drive"}, 2)
		op := find(p, "DIMM_A1", "update")
		if op == nil || op.Change != "" || op.Row.MissingCount != 0 || op.Row.SuspectedMissing || op.Row.Presence != "not_observed" || op.Row.Health != "ok" || op.Seen {
			t.Fatalf("%+v", op)
		}
	})
	t.Run("omitted once then twice", func(t *testing.T) {
		prev := []StoredComponent{stored("memory", "DIMM_A2", "S2", "ok")}
		p := Reconcile(prev, nil, all, 2)
		op := find(p, "DIMM_A2", "update")
		if op.Change != "" || op.Row.MissingCount != 1 || op.Row.SuspectedMissing {
			t.Fatalf("once: %+v", op)
		}
		prev[0].MissingCount = 1
		p = Reconcile(prev, nil, all, 2)
		op = find(p, "DIMM_A2", "update")
		if op.Change != "suspected_missing" || op.Row.MissingCount != 2 || !op.Row.SuspectedMissing {
			t.Fatalf("twice: %+v", op)
		}
		prev[0].MissingCount, prev[0].SuspectedMissing = 2, true
		p = Reconcile(prev, nil, all, 2)
		if op = find(p, "DIMM_A2", "update"); op.Change != "" || op.Row.MissingCount != 3 {
			t.Fatalf("no repeated change: %+v", op)
		}
		p = Reconcile(prev, []redfish.Component{obsComp("memory", "DIMM_A2", "S2", "ok")}, all, 2)
		if op = find(p, "DIMM_A2", "update"); op.Change != "returned" || op.Row.MissingCount != 0 || op.Row.SuspectedMissing || !op.Seen {
			t.Fatalf("returned: %+v", op)
		}
	})
	t.Run("a slot that was always empty is never missing", func(t *testing.T) {
		empty := StoredComponent{ID: uuid.New(), Category: "memory", SlotKey: "DIMM_B1", Presence: "absent", Health: "unknown"}
		for name, obs := range map[string][]redfish.Component{
			"still listed": {{Category: "memory", SlotKey: "DIMM_B1", Presence: "absent", Health: "unknown"}}, "no longer listed": nil} {
			p := Reconcile([]StoredComponent{empty}, obs, all, 2)
			if op := find(p, "DIMM_B1", "update"); op == nil || op.Row.MissingCount != 0 || op.Row.SuspectedMissing || op.Row.Presence != "absent" {
				t.Fatalf("%s: %+v", name, op)
			}
		}
		full := stored("memory", "DIMM_B1", "S1", "ok")
		full.MissingCount, full.Presence = 1, "absent"
		p := Reconcile([]StoredComponent{full}, []redfish.Component{{Category: "memory", SlotKey: "DIMM_B1", Presence: "absent", Health: "unknown"}}, all, 2)
		if op := find(p, "DIMM_B1", "update"); !op.Row.SuspectedMissing {
			t.Fatalf("a removed module must still become suspected missing: %+v", op)
		}
	})
	t.Run("replacement in the same slot", func(t *testing.T) {
		prev := []StoredComponent{stored("memory", "DIMM_A1", "OLD", "critical")}
		p := Reconcile(prev, []redfish.Component{obsComp("memory", "DIMM_A1", "NEW", "ok")}, all, 2)
		old, nw := find(p, "DIMM_A1", "retire"), find(p, "DIMM_A1", "insert")
		if old == nil || old.Row.ID != prev[0].ID || old.Change != "retired" || nw == nil || nw.Change != "replaced" ||
			nw.Before["serial"] != "OLD" || nw.After["serial"] != "NEW" {
			t.Fatalf("%+v", p.Ops)
		}
		if p.Ops[0].Action != "retire" {
			t.Fatal("retire must come before the insert (unique active slot)")
		}
	})
	t.Run("drive and volume stay separate", func(t *testing.T) {
		p := Reconcile(nil, []redfish.Component{obsComp("drive", "Disk.Bay.1", "D1", "critical"), obsComp("volume", "Disk.Virtual.0", "", "warning")}, all, 2)
		if len(p.Ops) != 2 || p.Ops[0].Row.Category == p.Ops[1].Row.Category {
			t.Fatalf("%+v", p.Ops)
		}
	})
}

func TestEventDedupAndReuse(t *testing.T) {
	ts := func(v string) redfish.Event {
		e := redfish.Event{LogURI: "/l", EntryID: "1", Message: "Boot", MessageID: s("SYS1")}
		if v != "" {
			tm := mustTime(v)
			e.Created = &tm
		}
		return e
	}
	a, b := ts("2026-12-01T01:00:00Z"), ts("2026-12-01T01:00:00Z")
	if Fingerprint(a) != Fingerprint(b) {
		t.Fatal("same entry must dedup")
	}
	if Fingerprint(a) == Fingerprint(ts("2026-12-02T01:00:00Z")) {
		t.Fatal("reused id with another time is a new event")
	}
	c := ts("2026-12-01T01:00:00Z")
	c.Message = "Other"
	if Fingerprint(a) == Fingerprint(c) {
		t.Fatal("reused id with another message is a new event")
	}
	if Fingerprint(ts("")) == Fingerprint(a) {
		t.Fatal("missing time differs from a time")
	}
	d := a
	d.LogURI = "/other"
	if Fingerprint(a) == Fingerprint(d) {
		t.Fatal("logs are distinct sources")
	}
}
