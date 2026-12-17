package xlsx

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"strings"
	"testing"
	"time"
)

func TestWrite(t *testing.T) {
	var buf bytes.Buffer
	v := 1.5
	rows := [][]any{{Bold("Judul")}, {"=1+1 <&>", 3, v, &v, (*float64)(nil), Percent(0.5), Date(time.Date(2026, 12, 1, 23, 0, 0, 0, time.UTC))}}
	if err := Write(&buf, "Energy", []int{10}, rows); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var sheet string
	for _, f := range z.File {
		rc, _ := f.Open()
		raw, _ := io.ReadAll(rc)
		d := xml.NewDecoder(bytes.NewReader(raw))
		for {
			if _, err := d.Token(); err == io.EOF {
				break
			} else if err != nil {
				t.Fatalf("%s is not well-formed: %v", f.Name, err)
			}
		}
		if f.Name == "xl/worksheets/sheet1.xml" {
			sheet = string(raw)
		}
	}
	for _, want := range []string{`=1+1 &lt;&amp;&gt;</t>`, `<c r="B2" s="0"><v>3</v>`, `<c r="D2" s="2"><v>1.5</v>`, `<c r="F2" s="3"><v>0.5</v>`, `<c r="G2" s="4"><v>46357</v>`} {
		if !strings.Contains(sheet, want) {
			t.Errorf("missing %s in %s", want, sheet)
		}
	}
	if strings.Contains(sheet, `r="E2"`) || strings.Contains(sheet, "<f>") {
		t.Errorf("a missing value must stay empty and text must not be a formula: %s", sheet)
	}
	if column(0) != "A" || column(25) != "Z" || column(26) != "AA" {
		t.Error("column names")
	}
}
