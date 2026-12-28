package main

import "math"

// scaleLoad multiplies the power and current readings of a fixture, so demo
// BMCs report different loads. Temperatures, fans and voltages are untouched,
// and a missing (null) reading stays missing.
func scaleLoad(res map[string]map[string]any, f float64) {
	for _, r := range res {
		scaleIn(r, f)
	}
}

func scaleIn(m map[string]any, f float64) {
	if u, _ := m["ReadingUnits"].(string); u == "Amps" {
		scaleKey(m, "CurrentReading", f)
	}
	scaleKey(m, "PowerConsumedWatts", f)
	for _, k := range []string{"PowerWatts", "InputCurrentAmps"} {
		if sub, ok := m[k].(map[string]any); ok {
			scaleKey(sub, "Reading", f)
		}
	}
	for k, v := range m {
		if k == "PowerWatts" || k == "InputCurrentAmps" {
			continue
		}
		switch x := v.(type) {
		case map[string]any:
			scaleIn(x, f)
		case []any:
			for _, e := range x {
				if em, ok := e.(map[string]any); ok {
					scaleIn(em, f)
				}
			}
		}
	}
}

func scaleKey(m map[string]any, k string, f float64) {
	if v, ok := m[k].(float64); ok {
		m[k] = math.Round(v*f*100) / 100
	}
}
