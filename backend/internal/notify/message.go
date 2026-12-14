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

// Format groups items into one Indonesian message.
func Format(items []Item, publicURL string, loc *time.Location) Message {
	if len(items) == 1 && items[0].Kind == "test" {
		return Message{Subject: "[DCIM] Pesan uji", Text: "[DCIM] Pesan uji: notifikasi dari DCIM sudah sampai."}
	}
	var opened, resolved int
	var lines []string
	for _, it := range items {
		if it.Kind == "test" {
			continue
		}
		label := "PERINGATAN"
		switch {
		case it.Kind == "resolved":
			label = "SELESAI"
			resolved++
		case it.Severity == "critical":
			label = "KRITIS"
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
		lines = append(lines, fmt.Sprintf("%s: %s%s, %s", label, oneLine(it.Title, maxTitle), site, it.At.In(loc).Format("02/01/2006 15:04")))
	}
	var parts []string
	if opened > 0 {
		parts = append(parts, fmt.Sprintf("%d alert baru", opened))
	}
	if resolved > 0 {
		parts = append(parts, fmt.Sprintf("%d selesai", resolved))
	}
	subject := "[DCIM] " + strings.Join(parts, ", ")
	if more := opened + resolved - len(lines); more > 0 {
		lines = append(lines, fmt.Sprintf("dan %d lainnya", more))
	}
	text := subject + "\n\n" + strings.Join(lines, "\n")
	if publicURL != "" {
		text += "\n\n" + strings.TrimRight(publicURL, "/") + "/monitoring/alerts"
	}
	return Message{Subject: subject, Text: text}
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
