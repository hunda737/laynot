package question

import (
	"strings"
	"testing"
)

const importHeader = "category,difficulty,daily,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am\n"

const goodRow = `books,easy,,What is 2+2?,2+2 ስንት ነው?,4,4,3,3,5,5,22,22,Basic sums.,መሰረታዊ ሂሳብ።` + "\n"

func parse(t *testing.T, csv string) ([]ImportRow, []RowError) {
	t.Helper()
	return ParseCSV(strings.NewReader(csv))
}

func messages(errs []RowError) string {
	var b strings.Builder
	for _, e := range errs {
		b.WriteString(e.Message + "\n")
	}
	return b.String()
}

func TestParseCSVGoodRow(t *testing.T) {
	rows, errs := parse(t, importHeader+goodRow)
	if len(errs) != 0 || len(rows) != 1 {
		t.Fatalf("rows=%d errs=%v", len(rows), errs)
	}
	r := rows[0]
	if r.Row != 2 || r.Category != "books" || r.Difficulty != "easy" || r.Daily {
		t.Errorf("row: %+v", r)
	}
	if r.Choices[0].En != "4" || r.Choices[1].En != "3" || r.Choices[3].En != "22" {
		t.Errorf("choices: %+v", r.Choices)
	}
	if r.Text.Am != "2+2 ስንት ነው?" || r.Fact.Am != "መሰረታዊ ሂሳብ።" {
		t.Errorf("amharic lost: %+v", r)
	}
}

func TestParseCSVExcelQuirks(t *testing.T) {
	// BOM, CRLF line endings, upper-case headers with spaces, columns in another order,
	// a blank padding row, and a quoted field with a comma, a quote and a line break.
	header := "\xEF\xBB\xBFCategory,Difficulty,Text EN,Text AM,Correct EN,Correct AM,Wrong1 EN,Wrong1 AM,Wrong2 EN,Wrong2 AM,Wrong3 EN,Wrong3 AM,Fact EN,Fact AM,Daily\r\n"
	row := `books,HARD,"Who said ""hello"", then
left?",ማን?,A,ሀ,B,ለ,C,ሐ,D,መ,"One, two",ሁለት,YES` + "\r\n"
	rows, errs := parse(t, header+row+",,,,,,,,,,,,,,\r\n")
	if len(errs) != 0 || len(rows) != 1 {
		t.Fatalf("rows=%d errs=%v", len(rows), errs)
	}
	r := rows[0]
	if r.Difficulty != "hard" || !r.Daily {
		t.Errorf("difficulty/daily: %+v", r)
	}
	if r.Text.En != "Who said \"hello\", then\nleft?" || r.Fact.En != "One, two" {
		t.Errorf("quoting: %q / %q", r.Text.En, r.Fact.En)
	}
}

func TestParseCSVRowNumbersFollowTheFile(t *testing.T) {
	// The second record spans two lines, so the bad third record is on line 5.
	multi := `books,easy,,"Line one
line two",ሁለት,A,ሀ,B,ለ,C,ሐ,D,መ,F,ፋ` + "\n"
	bad := strings.Replace(goodRow, "easy", "insane", 1)
	rows, errs := parse(t, importHeader+goodRow+multi+bad)
	if len(rows) != 2 {
		t.Fatalf("rows=%d", len(rows))
	}
	if len(errs) != 1 || errs[0].Row != 5 || !strings.Contains(errs[0].Message, "difficulty") {
		t.Fatalf("errs: %+v", errs)
	}
	if rows[1].Row != 3 {
		t.Errorf("multi-line row reported as line %d", rows[1].Row)
	}
}

func TestParseCSVProblemsUseColumnNames(t *testing.T) {
	row := `books,easy,maybe,,,4,4,3,3,3,x,22,22,` + strings.Repeat("a", 600) + `,ሂሳብ` + "\n"
	_, errs := parse(t, importHeader+row)
	all := messages(errs)
	for _, want := range []string{
		"daily must be",
		"text_en is required",
		"text_am is required",
		"wrong2 repeats", // "3" appears twice in English
		"fact_en is longer than 500",
	} {
		if !strings.Contains(all, want) {
			t.Errorf("missing %q in:\n%s", want, all)
		}
	}
	if strings.Contains(all, "choices[") || strings.Contains(all, "text.en") {
		t.Errorf("internal field names leaked:\n%s", all)
	}
}

func TestParseCSVFileProblems(t *testing.T) {
	cases := []struct{ name, csv, want string }{
		{"empty", "", "empty"},
		{"header only", importHeader, "no questions"},
		{"missing column", "category,difficulty\nbooks,easy\n", "missing: text_en"},
		{"misspelt column", strings.Replace(importHeader, "wrong1_en", "wrong_1_en", 1) + goodRow, "unrecognised columns"},
		{"repeated column", strings.Replace(importHeader, "fact_am", "fact_en", 1) + goodRow, "twice"},
		{"bad quoting", importHeader + `books,easy,,"unterminated,x` + "\n", "not valid CSV"},
	}
	for _, c := range cases {
		rows, errs := parse(t, c.csv)
		if len(rows) != 0 || len(errs) != 1 || errs[0].Row != 0 || !strings.Contains(errs[0].Message, c.want) {
			t.Errorf("%s: rows=%d errs=%+v, want message containing %q", c.name, len(rows), errs, c.want)
		}
	}
}

func TestParseCSVRowLimit(t *testing.T) {
	csv := importHeader + strings.Repeat(goodRow, MaxImportRows+1)
	if rows, errs := parse(t, csv); len(rows) != 0 || len(errs) != 1 || !strings.Contains(errs[0].Message, "too many rows") {
		t.Fatalf("rows=%d errs=%+v", len(rows), errs)
	}
	if rows, errs := parse(t, importHeader+strings.Repeat(goodRow, MaxImportRows)); len(rows) != MaxImportRows || len(errs) != 0 {
		t.Fatalf("at the limit: rows=%d errs=%+v", len(rows), errs)
	}
}

const gameHeader = importHeader_ + ",tags,group_id,expires_at\n"

const importHeader_ = "category,difficulty,daily,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am"

func TestParseCSVGameColumns(t *testing.T) {
	row := `books,easy,,What is 2+2?,2+2 ስንት ነው?,4,4,3,3,5,5,22,22,Basic sums.,መሰረታዊ ሂሳብ።,Sums | Maths;sums,twin-1,2026-12-31` + "\n"
	rows, errs := parse(t, gameHeader+row)
	if len(errs) != 0 || len(rows) != 1 {
		t.Fatalf("rows=%d errs=%v", len(rows), errs)
	}
	r := rows[0]
	// Tags split on | or ;, trimmed, lower-cased and de-duplicated, keeping the first as the subtopic.
	if strings.Join(r.Tags, ",") != "sums,maths" || r.GroupID != "twin-1" {
		t.Errorf("tags=%v group=%q", r.Tags, r.GroupID)
	}
	// The question is served through the end of its last day.
	if r.ExpiresAt == nil || r.ExpiresAt.Format("2006-01-02 15:04:05") != "2026-12-31 23:59:59" {
		t.Errorf("expiry: %v", r.ExpiresAt)
	}

	// The game columns are optional: a file without them still imports, with no tags, group or expiry.
	rows, errs = parse(t, importHeader+goodRow)
	if len(errs) != 0 || len(rows) != 1 || len(rows[0].Tags) != 0 || rows[0].GroupID != "" || rows[0].ExpiresAt != nil {
		t.Fatalf("without the game columns: rows=%v errs=%v", rows, errs)
	}
}

func TestParseCSVGameColumnProblems(t *testing.T) {
	bad := `books,easy,,What is 2+2?,2+2 ስንት ነው?,4,4,3,3,5,5,22,22,Basic sums.,መሰረታዊ ሂሳብ።,a|b|c|d|e|f|g|h|i,,31/12/2026` + "\n"
	_, errs := parse(t, gameHeader+bad)
	msg := messages(errs)
	if !strings.Contains(msg, "expires_at must be a date") || !strings.Contains(msg, "at most 8 tags") {
		t.Fatalf("problems: %q", msg)
	}
}
