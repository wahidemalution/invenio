package monitoring

import (
	"github.com/google/uuid"

	"invenio/backend/internal/redfish"
)

// MissingThreshold is how many consecutive complete inventories may omit a
// component before it is suspected missing (plan 9.1).
const MissingThreshold = 2

// StoredComponent is an active (not retired) component row.
type StoredComponent struct {
	ID               uuid.UUID
	Category         string
	SlotKey          string
	URI              string
	Serial           *string
	PartNumber       *string
	Model            *string
	CapacityMiB      *int64
	Health           string
	StateRaw         *string
	Presence         string
	MissingCount     int
	SuspectedMissing bool
}

// Op is one write: insert a new component, update an existing one, or
// retire one replaced in its slot. Change, when set, is the kind of the
// append-only change record, with Before and After as evidence.
type Op struct {
	Action        string // insert, update, retire
	Row           StoredComponent
	Seen          bool // observed in this run (moves last_seen_at)
	Change        string
	Before, After map[string]any
}

type Plan struct{ Ops []Op }

func key(cat, slot string) string { return cat + "\x00" + slot }

// Reconcile compares the active components with one observation. Only
// categories in complete may mark anything missing; a component omitted
// from an incomplete category keeps its values and is "not observed".
func Reconcile(prev []StoredComponent, obs []redfish.Component, complete []string, threshold int) Plan {
	done := map[string]bool{}
	for _, c := range complete {
		done[c] = true
	}
	byKey := map[string]StoredComponent{}
	for _, p := range prev {
		byKey[key(p.Category, p.SlotKey)] = p
	}
	var retires, rest []Op
	seen := map[string]bool{}
	for _, o := range obs {
		k := key(o.Category, o.SlotKey)
		if seen[k] {
			continue // duplicate slot in one answer: first wins
		}
		seen[k] = true
		row := fromObservation(o)
		p, ok := byKey[k]
		switch {
		case !ok:
			rest = append(rest, Op{Action: "insert", Row: row, Seen: true, Change: "appeared", After: evidence(row)})
		case p.Serial != nil && row.Serial != nil && *p.Serial != *row.Serial:
			retires = append(retires, Op{Action: "retire", Row: p, Change: "retired", Before: evidence(p)})
			rest = append(rest, Op{Action: "insert", Row: row, Seen: true, Change: "replaced", Before: evidence(p), After: evidence(row)})
		default:
			row.ID = p.ID
			op := Op{Action: "update", Row: row, Seen: true}
			if o.Presence == "absent" && neverInstalled(p) {
				// Some BMCs list their empty slots; nothing was removed.
			} else if o.Presence == "absent" {
				// The BMC says explicitly that the slot is empty now.
				row.MissingCount = p.MissingCount + 1
				row.SuspectedMissing = p.SuspectedMissing || row.MissingCount >= threshold
				op.Row = row
				if row.SuspectedMissing && !p.SuspectedMissing {
					op.Change, op.Before, op.After = "suspected_missing", evidence(p), evidence(row)
				}
			} else if p.SuspectedMissing {
				op.Change, op.Before, op.After = "returned", evidence(p), evidence(row)
			}
			if op.Change == "" && p.Health != row.Health {
				op.Change, op.Before, op.After = "health_changed", evidence(p), evidence(row)
			}
			rest = append(rest, op)
		}
	}
	for _, p := range prev {
		k := key(p.Category, p.SlotKey)
		if seen[k] {
			continue
		}
		if neverInstalled(p) {
			rest = append(rest, Op{Action: "update", Row: p})
			continue
		}
		row := p
		row.Presence = "not_observed"
		op := Op{Action: "update", Row: row}
		if done[p.Category] {
			row.MissingCount = p.MissingCount + 1
			if row.MissingCount >= threshold && !p.SuspectedMissing {
				row.SuspectedMissing = true
				op.Change, op.Before, op.After = "suspected_missing", evidence(p), map[string]any{"missing_count": row.MissingCount, "uri": p.URI}
			}
			op.Row = row
		}
		rest = append(rest, op)
	}
	// Retire first: the active slot must be free before the new row.
	return Plan{Ops: append(retires, rest...)}
}

// neverInstalled: the slot was empty when first listed and still is. A
// module that was removed has counted at least one missing inventory.
func neverInstalled(p StoredComponent) bool {
	return p.Presence == "absent" && p.MissingCount == 0 && !p.SuspectedMissing
}

func fromObservation(o redfish.Component) StoredComponent {
	return StoredComponent{Category: o.Category, SlotKey: o.SlotKey, URI: o.URI, Serial: o.Serial, PartNumber: o.PartNumber,
		Model: o.Model, CapacityMiB: o.CapacityMiB, Health: o.Health, StateRaw: o.StateRaw, Presence: o.Presence}
}

// evidence is the bounded record kept with a change.
func evidence(c StoredComponent) map[string]any {
	m := map[string]any{"health": c.Health, "presence": c.Presence, "uri": c.URI}
	if c.Serial != nil {
		m["serial"] = *c.Serial
	}
	if c.StateRaw != nil {
		m["state_raw"] = *c.StateRaw
	}
	return m
}
