package httpapi

import (
	"context"
	"net/http"
	"net/netip"
	"strings"

	"github.com/google/uuid"

	"invenio/backend/internal/ipam"
	"invenio/backend/internal/store"
)

const (
	recordedBatch = 500
	// Partial searches test every address, so they stop at an IPv4 /16.
	minSearchableBits = 16
)

// listAvailable lists the usable addresses of a leaf prefix without a record
// in its VRF (ADR-0025). Nothing is contacted: "available" means not recorded.
func (a *api) listAvailable(w http.ResponseWriter, r *http.Request) {
	p, ok := a.loadPrefix(w, r)
	if !ok {
		return
	}
	if p.ChildCount > 0 {
		WriteError(w, r, http.StatusConflict, "prefix_not_leaf", "Open one of the child prefixes; a parent prefix is represented by its children.", map[string]any{"child_count": p.ChildCount})
		return
	}
	first, last := ipam.UsableRange(p.Network)
	key, _, ok := readCursor(w, r)
	if !ok {
		return
	}
	if key != "" {
		after, err := ipam.ParseAddress(key)
		if err != nil || !ipam.Assignable(p.Network, after) || after == last {
			invalid(w, r, "cursor", "The cursor is not valid. Start again from the first page.")
			return
		}
		first = after.Next()
	}
	var match func(netip.Addr) bool
	if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
		if p.Network.Addr().Is4() && p.Network.Bits() >= minSearchableBits {
			match = func(x netip.Addr) bool {
				s := x.String()
				return strings.HasPrefix(s, q) || strings.HasSuffix(s, "."+q)
			}
		} else {
			x, err := ipam.ParseAddress(q)
			if err != nil {
				invalid(w, r, "q", "Enter a complete address to search a network of this size.")
				return
			}
			if !ipam.Assignable(p.Network, x) || x.Less(first) {
				writeJSON(w, http.StatusOK, page[string]{Items: []string{}})
				return
			}
			first, last = x, x
		}
	}
	limit := int(pageLimit(r))
	free, err := freeAddresses(r.Context(), a.d.Auth.Queries(), p.VrfID, first, last, limit+1, match)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[string]{Items: []string{}}
	for i, x := range free {
		if i == limit {
			c := encodeCursor(free[i-1].String(), uuid.Nil)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, x.String())
	}
	writeJSON(w, http.StatusOK, out)
}

// freeAddresses returns up to max addresses in [first, last] that have no
// record. It walks the gaps between recorded addresses, so without a match its
// cost follows the records and max, never the size of the range.
func freeAddresses(ctx context.Context, q *store.Queries, vrf uuid.UUID, first, last netip.Addr, max int, match func(netip.Addr) bool) ([]netip.Addr, error) {
	var out []netip.Addr
	next := first
	for next.IsValid() && !last.Less(next) {
		recorded, err := q.RecordedInRange(ctx, store.RecordedInRangeParams{VrfID: vrf, FirstAddr: next, LastAddr: last, PageLimit: recordedBatch})
		if err != nil {
			return nil, err
		}
		for i := 0; next.IsValid() && !last.Less(next); next = next.Next() {
			if i < len(recorded) && next == recorded[i] {
				i++
				continue
			}
			if i == len(recorded) && i == recordedBatch {
				break // more records may follow
			}
			if match == nil || match(next) {
				if out = append(out, next); len(out) == max {
					return out, nil
				}
			}
		}
	}
	return out, nil
}
