package main

import "testing"

// The demo gives every rack its own load; only power and current change.
func TestScaleLoad(t *testing.T) {
	res := map[string]map[string]any{
		"/Power": {"PowerControl": []any{map[string]any{"PowerConsumedWatts": 200.0}}},
		"/Env":   {"PowerWatts": map[string]any{"Reading": 100.0}},
		"/PSU":   {"InputCurrentAmps": map[string]any{"Reading": 1.0}},
		"/Dell":  {"CurrentReading": 5.0, "ReadingUnits": "Amps"},
		"/Temp":  {"ReadingCelsius": 40.0, "Reading": 40.0},
		"/Volt":  {"CurrentReading": 230.0, "ReadingUnits": "Volts"},
		"/Null":  {"PowerConsumedWatts": nil},
	}
	scaleLoad(res, 1.5)
	if got := res["/Power"]["PowerControl"].([]any)[0].(map[string]any)["PowerConsumedWatts"]; got != 300.0 {
		t.Fatalf("watts %v", got)
	}
	if got := res["/Env"]["PowerWatts"].(map[string]any)["Reading"]; got != 150.0 {
		t.Fatalf("environment watts %v", got)
	}
	if got := res["/PSU"]["InputCurrentAmps"].(map[string]any)["Reading"]; got != 1.5 {
		t.Fatalf("psu amps %v", got)
	}
	if got := res["/Dell"]["CurrentReading"]; got != 7.5 {
		t.Fatalf("dell amps %v", got)
	}
	if res["/Temp"]["ReadingCelsius"] != 40.0 || res["/Temp"]["Reading"] != 40.0 || res["/Volt"]["CurrentReading"] != 230.0 {
		t.Fatalf("only power and current scale: %v %v", res["/Temp"], res["/Volt"])
	}
	if res["/Null"]["PowerConsumedWatts"] != nil {
		t.Fatal("a missing reading stays missing")
	}
}
