// Package xlsx writes one-sheet Excel workbooks with the standard library.
// Text is stored as inline strings, so no cell can become a formula.
package xlsx

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
)

// Bold is a heading cell; Percent shows 0.5 as 50%; Date shows the calendar
// day only. Other cells are string, int, float64, *float64 (nil: empty) or nil.
type (
	Bold    string
	Percent float64
	Date    time.Time
	// Head is a centred heading on a light fill. Strong, Warning and Critical
	// are bold numbers, the last two on a coloured fill.
	Head     string
	Strong   float64
	Warning  float64
	Critical float64
)

// Sheet is one worksheet. Widths are column widths in characters. The first
// FreezeRows rows and FreezeCols columns stay in view while scrolling.
type Sheet struct {
	Name                   string
	Widths                 []int
	Rows                   [][]any
	Merges                 []string
	FreezeRows, FreezeCols int
}

// Range names the cells between two corners, counted from 0.
func Range(row, col, toRow, toCol int) string {
	return column(col) + strconv.Itoa(row+1) + ":" + column(toCol) + strconv.Itoa(toRow+1)
}

const (
	styleBold = iota + 1
	styleNumber
	stylePercent
	styleDate
	styleHead
	styleStrong
	styleWarning
	styleCritical
)

const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n"

var parts = [][2]string{
	{"[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`},
	{"_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
	{"xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`},
	{"xl/styles.xml", `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\-mm\-dd"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBE7"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFC35C"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFC0263F"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="4" fontId="1" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="4" fontId="2" fillId="4" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`},
}

// Write writes rows to a workbook with one sheet. widths are column widths
// in characters.
func Write(w io.Writer, sheet string, widths []int, rows [][]any) error {
	return WriteSheet(w, Sheet{Name: sheet, Widths: widths, Rows: rows})
}

// WriteSheet writes a workbook with one sheet.
func WriteSheet(w io.Writer, s Sheet) error {
	z := zip.NewWriter(w)
	put := func(name, body string) error {
		f, err := z.Create(name)
		if err == nil {
			_, err = io.WriteString(f, header+body)
		}
		return err
	}
	for _, p := range parts {
		if err := put(p[0], p[1]); err != nil {
			return err
		}
	}
	if err := put("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="`+esc(s.Name)+`" sheetId="1" r:id="rId1"/></sheets></workbook>`); err != nil {
		return err
	}
	var b strings.Builder
	b.WriteString(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`)
	if s.FreezeRows > 0 || s.FreezeCols > 0 {
		split := ""
		if s.FreezeCols > 0 {
			split += fmt.Sprintf(` xSplit="%d"`, s.FreezeCols)
		}
		if s.FreezeRows > 0 {
			split += fmt.Sprintf(` ySplit="%d"`, s.FreezeRows)
		}
		pane := "bottomRight"
		if s.FreezeCols == 0 {
			pane = "bottomLeft"
		} else if s.FreezeRows == 0 {
			pane = "topRight"
		}
		fmt.Fprintf(&b, `<sheetViews><sheetView workbookViewId="0"><pane%s topLeftCell="%s%d" activePane="%s" state="frozen"/></sheetView></sheetViews>`, split, column(s.FreezeCols), s.FreezeRows+1, pane)
	}
	b.WriteString(`<cols>`)
	for i, n := range s.Widths {
		fmt.Fprintf(&b, `<col min="%d" max="%d" width="%d" customWidth="1"/>`, i+1, i+1, n)
	}
	b.WriteString(`</cols><sheetData>`)
	for i, row := range s.Rows {
		fmt.Fprintf(&b, `<row r="%d">`, i+1)
		for j, v := range row {
			if err := cell(&b, column(j)+strconv.Itoa(i+1), v); err != nil {
				return err
			}
		}
		b.WriteString(`</row>`)
	}
	b.WriteString(`</sheetData>`)
	if len(s.Merges) > 0 {
		fmt.Fprintf(&b, `<mergeCells count="%d">`, len(s.Merges))
		for _, m := range s.Merges {
			fmt.Fprintf(&b, `<mergeCell ref="%s"/>`, m)
		}
		b.WriteString(`</mergeCells>`)
	}
	b.WriteString(`</worksheet>`)
	if err := put("xl/worksheets/sheet1.xml", b.String()); err != nil {
		return err
	}
	return z.Close()
}

func cell(b *strings.Builder, ref string, v any) error {
	text := func(style int, s string) {
		fmt.Fprintf(b, `<c r="%s" s="%d" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>`, ref, style, esc(s))
	}
	number := func(style int, f float64) {
		fmt.Fprintf(b, `<c r="%s" s="%d"><v>%s</v></c>`, ref, style, strconv.FormatFloat(f, 'f', -1, 64))
	}
	switch x := v.(type) {
	case nil:
	case string:
		text(0, x)
	case Bold:
		text(styleBold, string(x))
	case Head:
		text(styleHead, string(x))
	case Strong:
		number(styleStrong, float64(x))
	case Warning:
		number(styleWarning, float64(x))
	case Critical:
		number(styleCritical, float64(x))
	case int:
		number(0, float64(x))
	case float64:
		number(styleNumber, x)
	case *float64:
		if x != nil {
			number(styleNumber, *x)
		}
	case Percent:
		number(stylePercent, float64(x))
	case Date:
		t := time.Time(x)
		day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
		// Excel counts days from 1899-12-30.
		number(styleDate, day.Sub(time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)).Hours()/24)
	default:
		return fmt.Errorf("xlsx: unsupported cell type %T", v)
	}
	return nil
}

// column names: 0 is A, 26 is AA.
func column(i int) string {
	s := ""
	for i++; i > 0; i = (i - 1) / 26 {
		s = string(rune('A'+(i-1)%26)) + s
	}
	return s
}

func esc(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s)) // a bytes.Buffer never fails
	return b.String()
}
