package xlsx

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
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

func TestWriteSheetLayout(t *testing.T) {
	var buf bytes.Buffer
	if err := WriteSheet(&buf, Sheet{Name: "S", Widths: []int{10}, FreezeRows: 2, FreezeCols: 1, Merges: []string{Range(0, 1, 0, 3)},
		Rows: [][]any{{nil, Head("Rak4"), Head(""), Head("")}, {Strong(1), Warning(2), Critical(3)}}}); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	read := func(name string) string {
		f, err := z.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(f)
		return string(raw)
	}
	sheet := read("xl/worksheets/sheet1.xml")
	for _, want := range []string{`<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>`, `</sheetData><mergeCells count="1"><mergeCell ref="B1:D1"/></mergeCells></worksheet>`,
		`<c r="B1" s="5"`, `<c r="A2" s="6"><v>1</v>`, `<c r="B2" s="7"><v>2</v>`, `<c r="C2" s="8"><v>3</v>`} {
		if !strings.Contains(sheet, want) {
			t.Errorf("missing %s in %s", want, sheet)
		}
	}
	styles := read("xl/styles.xml")
	for _, x := range [][2]string{{"fonts", "<font>"}, {"fills", "<fill>"}} {
		if n := strings.Count(styles, x[1]); !strings.Contains(styles, fmt.Sprintf(`<%s count="%d">`, x[0], n)) {
			t.Errorf("%s count is not %d", x[0], n)
		}
	}
	if n := strings.Count(styles[strings.Index(styles, "<cellXfs"):], "<xf "); n != styleCritical+1 {
		t.Errorf("%d cell styles, want %d", n, styleCritical+1)
	}
}
