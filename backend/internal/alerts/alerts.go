// Package alerts decides, per rule condition, whether an alert opens, stays
// active, counts a healthy observation or resolves (ADR-0009). It holds no
// state: the worker reads conditions and active alerts from the database.
package alerts

import (
	"time"

	"github.com/google/uuid"
)

// State of one condition at evaluation time.
type State int

const (
	// Unknown: no fresh evidence either way (stale, missing, suppressed by
	// a parent). Never opens and never resolves anything.
	Unknown State = iota
	Bad
	Healthy
)

// ResolveAfter is the number of fresh healthy observations, each newer
// than the last one counted, that resolve an alert.
const ResolveAfter = 2

// Key identifies an alert: rule, endpoint (nil for global rules), scope.
type Key struct {
	Rule       string
	EndpointID *uuid.UUID
	Scope      string
}

type Condition struct {
	Key        Key
	State      State
	ObservedAt time.Time
	Severity   string
	Title      string
	Evidence   map[string]any
	SiteID     *uuid.UUID
	DeviceID   *uuid.UUID
}

// Active is the part of a stored, unresolved alert that decisions need.
type Active struct {
	Status         string
	Severity       string
	HealthyStreak  int
	LastObservedAt *time.Time
}

type Action int

const (
	None Action = iota
	Open
	Touch   // still bad: refresh last seen, evidence and severity
	Count   // one more fresh healthy observation
	Resolve // enough fresh healthy observations
)

type Decision struct {
	Action        Action
	HealthyStreak int
}

func Decide(a *Active, c Condition) Decision {
	if a == nil {
		if c.State == Bad {
			return Decision{Action: Open}
		}
		return Decision{}
	}
	switch c.State {
	case Bad:
		return Decision{Action: Touch}
	case Healthy:
		if a.LastObservedAt != nil && !c.ObservedAt.After(*a.LastObservedAt) {
			return Decision{HealthyStreak: a.HealthyStreak}
		}
		n := a.HealthyStreak + 1
		if n >= ResolveAfter {
			return Decision{Action: Resolve, HealthyStreak: n}
		}
		return Decision{Action: Count, HealthyStreak: n}
	}
	return Decision{HealthyStreak: a.HealthyStreak}
}
