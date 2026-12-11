package bmc

import (
	"errors"
	"strings"
	"testing"
)

const header = "asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password\n"

func collect(t *testing.T, in string, max int) ([]Row, error) {
	t.Helper()
	var rows []Row
	for row, err := range ParseCSV(strings.NewReader(in), max) {
		if err != nil {
			if errors.Is(err, ErrRowFields) {
				rows = append(rows, row)
				continue
			}
			return rows, err
		}
		rows = append(rows, row)
	}
	return rows, nil
}

func TestParseCSVLimits(t *testing.T) {
	t.Run("too many rows", func(t *testing.T) {
		var b strings.Builder
		b.WriteString(header)
		for range 5001 {
			b.WriteString("A,LAB,R01,h,192.0.2.11,443,u,FAKE_PASSWORD_1\n")
		}
		if _, err := collect(t, b.String(), 5000); !errors.Is(err, ErrTooManyRows) {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("missing column", func(t *testing.T) {
		if _, err := collect(t, "asset_tag,site_code,hostname,bmc_ip,bmc_port,username,password\n", 10); !errors.Is(err, ErrInvalidHeader) {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("unknown or duplicate column", func(t *testing.T) {
		for _, h := range []string{strings.TrimSpace(header) + ",notes\n", strings.TrimSpace(header) + ",password\n"} {
			if _, err := collect(t, h, 10); !errors.Is(err, ErrInvalidHeader) {
				t.Fatalf("%q: got %v", h, err)
			}
		}
	})
	t.Run("empty file", func(t *testing.T) {
		if _, err := collect(t, "", 10); !errors.Is(err, ErrInvalidHeader) {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("formula cells stay data, BOM and order", func(t *testing.T) {
		in := "\uFEFFpassword,username,bmc_port,bmc_ip,hostname,rack_code,site_code,asset_tag,pin_sha256\n" +
			"FAKE_PASSWORD_1,u,,192.0.2.11,\"=HYPERLINK(\"\"x\"\")\",R01,LAB,+cmd|' /C calc'!A0," + strings.Repeat("ab", 32) + "\n"
		rows, err := collect(t, in, 10)
		if err != nil || len(rows) != 1 {
			t.Fatalf("rows=%v err=%v", rows, err)
		}
		r := rows[0]
		if r.No != 1 || r.Hostname != `=HYPERLINK("x")` || r.AssetTag != "+cmd|' /C calc'!A0" || r.BMCPort != "" || string(r.Password) != "FAKE_PASSWORD_1" || r.PinSHA256 != strings.Repeat("ab", 32) {
			t.Fatalf("%+v", r)
		}
	})
	t.Run("wrong field count is a row error", func(t *testing.T) {
		rows, err := collect(t, header+"A,LAB\nB,LAB,R01,h,192.0.2.12,443,u,FAKE_PASSWORD_2\n", 10)
		if err != nil || len(rows) != 2 || rows[0].No != 1 || rows[1].AssetTag != "B" {
			t.Fatalf("rows=%+v err=%v", rows, err)
		}
	})
}
