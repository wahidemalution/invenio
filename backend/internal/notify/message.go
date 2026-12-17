// Package notify sends alerts outside the application through a webhook and
// by email (ADR-0013). Both channels are off until an operator configures
// them. Errors are short codes: they never contain the URL, a token or the
// address of the receiver.
package notify

import (
	"fmt"
	"strings"
	"time"
	"unicode"

	"invenio/backend/internal/alerts"
)

// maxLines keeps one message below the 4096 characters Telegram accepts.
const (
	maxLines = 20
	maxTitle = 120
)

// Item is one alert change in a message.
type Item struct {
	Kind     string // opened, resolved, test
	Severity string
	Title    string
	Site     string // empty for platform alerts
	At       time.Time
}

type Message struct {
	Subject string
	Text    string
}

// Format groups items into one English message (ADR-0015).
func Format(items []Item, publicURL string, loc *time.Location) Message {
	if len(items) == 1 && items[0].Kind == "test" {
		return Message{Subject: "[DCIM] Test message", Text: "[DCIM] Test message: DCIM notification delivered successfully."}
	}
	var opened, resolved int
	var lines []string
	for _, it := range items {
		if it.Kind == "test" {
			continue
		}
		label := "WARNING"
		switch {
		case it.Kind == "resolved":
			label = "RESOLVED"
			resolved++
		case it.Severity == "critical":
			label = "CRITICAL"
			opened++
		default:
			opened++
		}
		if len(lines) == maxLines {
			continue
		}
		site := ""
		if it.Site != "" {
			site = " (" + oneLine(it.Site, 40) + ")"
		}
		// An alert stored before ADR-0015 may still carry its Indonesian title.
		title := alerts.DisplayTitle("", it.Title)
		lines = append(lines, fmt.Sprintf("%s: %s%s, %s", label, oneLine(title, maxTitle), site, it.At.In(loc).Format("02/01/2006 15:04")))
	}
	var parts []string
	if opened > 0 {
		parts = append(parts, plural(opened, "new alert", "new alerts"))
	}
	if resolved > 0 {
		parts = append(parts, plural(resolved, "resolved alert", "resolved alerts"))
	}
	subject := "[DCIM] " + strings.Join(parts, ", ")
	if more := opened + resolved - len(lines); more > 0 {
		lines = append(lines, fmt.Sprintf("and %d more", more))
	}
	text := subject + "\n\n" + strings.Join(lines, "\n")
	if publicURL != "" {
		text += "\n\n" + strings.TrimRight(publicURL, "/") + "/monitoring/alerts"
	}
	return Message{Subject: subject, Text: text}
}

// plural writes "1 new alert" or "2 new alerts".
func plural(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}

// oneLine makes a name safe inside a chat message: no new lines, no hidden
// direction changes, and no markup that mentions people or disguises a link.
func oneLine(s string, n int) string {
	s = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		switch {
		case unicode.IsControl(r):
			return ' '
		case unicode.Is(unicode.Cf, r):
			return -1
		case r == '<':
			return '('
		case r == '>':
			return ')'
		case r == '@':
			return '＠'
		}
		return r
	}, s)), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}
