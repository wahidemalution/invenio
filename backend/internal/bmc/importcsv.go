package bmc

import (
	"encoding/csv"
	"errors"
	"io"
	"iter"
	"strings"
)

// Bulk CSV columns (plan section 8, step 5). pin_sha256 is optional and
// required per row only when the batch uses pin trust.
var csvColumns = []string{"asset_tag", "site_code", "rack_code", "hostname", "bmc_ip", "bmc_port", "username", "password"}

const csvOptional = "pin_sha256"

var (
	ErrInvalidHeader = errors.New("bmc csv: invalid header")
	ErrTooManyRows   = errors.New("bmc csv: too many rows")
	ErrInvalidCSV    = errors.New("bmc csv: malformed file")
	// ErrRowFields marks one row with the wrong number of fields; parsing
	// continues with the next row.
	ErrRowFields = errors.New("bmc csv: wrong number of fields")
)

// Row is one data row. Password is a fresh slice the caller must clear.
// Cells are kept verbatim: a value starting with = + - @ is data, never
// evaluated, and is escaped only if it is ever exported.
type Row struct {
	No        int
	AssetTag  string
	SiteCode  string
	RackCode  string
	Hostname  string
	BMCIP     string
	BMCPort   string
	Username  string
	Password  []byte
	PinSHA256 string
}

// ParseCSV streams rows. It yields (Row{}, err) and stops on a header,
// syntax or row-limit error; it yields (Row{No}, ErrRowFields) for a row
// with the wrong field count and continues.
func ParseCSV(r io.Reader, maxRows int) iter.Seq2[Row, error] {
	return func(yield func(Row, error) bool) {
		cr := csv.NewReader(r)
		cr.ReuseRecord = false
		head, err := cr.Read()
		if err != nil {
			yield(Row{}, ErrInvalidHeader)
			return
		}
		idx, ok := headerIndex(head)
		if !ok {
			yield(Row{}, ErrInvalidHeader)
			return
		}
		cr.FieldsPerRecord = len(head)
		n := 0
		for {
			rec, err := cr.Read()
			if err == io.EOF {
				return
			}
			n++
			if n > maxRows {
				yield(Row{}, ErrTooManyRows)
				return
			}
			if err != nil {
				var pe *csv.ParseError
				if errors.As(err, &pe) && errors.Is(pe.Err, csv.ErrFieldCount) {
					if !yield(Row{No: n}, ErrRowFields) {
						return
					}
					continue
				}
				yield(Row{}, ErrInvalidCSV)
				return
			}
			get := func(c string) string {
				if i, ok := idx[c]; ok {
					return strings.TrimSpace(rec[i])
				}
				return ""
			}
			row := Row{No: n, AssetTag: get("asset_tag"), SiteCode: get("site_code"), RackCode: get("rack_code"), Hostname: get("hostname"),
				BMCIP: get("bmc_ip"), BMCPort: get("bmc_port"), Username: get("username"), PinSHA256: get(csvOptional),
				Password: []byte(rec[idx["password"]])}
			rec[idx["password"]] = ""
			if !yield(row, nil) {
				clear(row.Password)
				return
			}
		}
	}
}

func headerIndex(head []string) (map[string]int, bool) {
	allowed := map[string]bool{csvOptional: true}
	for _, c := range csvColumns {
		allowed[c] = true
	}
	idx := map[string]int{}
	for i, h := range head {
		h = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(h, "\uFEFF")))
		if !allowed[h] {
			return nil, false
		}
		if _, dup := idx[h]; dup {
			return nil, false
		}
		idx[h] = i
	}
	for _, c := range csvColumns {
		if _, ok := idx[c]; !ok {
			return nil, false
		}
	}
	return idx, true
}
