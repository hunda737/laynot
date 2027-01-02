package question

import (
	"bufio"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/picture"
)

// Limits for one CSV upload. The row cap keeps a whole import inside the server's request timeout.
const (
	MaxImportBytes = 2 << 20
	MaxImportRows  = 500
	importLinkTime = 2 * time.Minute // for downloading every picture link of a file
)

// ImportColumns lists the columns a CSV may have. Order in the file is free; "daily" is optional.
var ImportColumns = []string{
	"category", "difficulty", "daily",
	"text_en", "text_am",
	"correct_en", "correct_am",
	"wrong1_en", "wrong1_am",
	"wrong2_en", "wrong2_am",
	"wrong3_en", "wrong3_am",
	"fact_en", "fact_am",
	"tags", "group_id", "expires_at", "picture",
}

// optionalColumns may be left out of the header.
var optionalColumns = []string{"daily", "tags", "group_id", "expires_at", "picture"}

// RowError is one problem in an upload. Row is the line in the file (the header is line 1);
// 0 means the problem is with the file as a whole.
type RowError struct {
	Row     int    `json:"row"`
	Message string `json:"message"`
}

// ImportReport is what an upload returns. Nothing is created unless Errors is empty and DryRun is false.
type ImportReport struct {
	Rows    int        `json:"rows"`
	Created int        `json:"created"`
	DryRun  bool       `json:"dryRun"`
	Errors  []RowError `json:"errors"`
}

// ImportRow is one parsed question and the line it came from.
type ImportRow struct {
	Row int
	Content
	Link string // a web link to the picture, which is still to be downloaded
}

// ParseCSV reads an upload. It returns every row that parsed and passed validation, and a problem
// for each one that didn't, so a person can fix the whole file in one pass. A file that can't be
// read at all (bad quoting, missing columns) stops at the first problem.
func ParseCSV(r io.Reader) ([]ImportRow, []RowError) {
	br := bufio.NewReader(r)
	if b, err := br.Peek(3); err == nil && string(b) == "\xEF\xBB\xBF" { // Excel's UTF-8 byte order mark
		_, _ = br.Discard(3)
	}
	cr := csv.NewReader(br)
	cr.FieldsPerRecord = -1 // short rows are reported by validation, not by the parser
	cr.TrimLeadingSpace = true

	header, err := cr.Read()
	if errors.Is(err, io.EOF) {
		return nil, []RowError{{0, "the file is empty"}}
	}
	if err != nil {
		return nil, []RowError{{0, csvProblem(err)}}
	}
	col, problem := mapHeader(header)
	if problem != "" {
		return nil, []RowError{{0, problem}}
	}

	var rows []ImportRow
	var errs []RowError
	seen := 0 // non-blank data rows
	for {
		rec, err := cr.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, append(errs, RowError{0, csvProblem(err)})
		}
		line, _ := cr.FieldPos(0)
		if blank(rec) {
			continue // Excel pads exports with empty rows
		}
		seen++
		if seen > MaxImportRows {
			return nil, []RowError{{0, fmt.Sprintf("too many rows: at most %d questions per upload", MaxImportRows)}}
		}
		c, link, rowErrs := buildContent(rec, col)
		if len(rowErrs) > 0 {
			for _, m := range rowErrs {
				errs = append(errs, RowError{line, m})
			}
			continue
		}
		rows = append(rows, ImportRow{Row: line, Content: c, Link: link})
	}
	if seen == 0 {
		return nil, []RowError{{0, "the file has a header but no questions"}}
	}
	return rows, errs
}

func csvProblem(err error) string {
	var pe *csv.ParseError
	if errors.As(err, &pe) {
		return fmt.Sprintf("line %d is not valid CSV (%v)", pe.StartLine, pe.Err)
	}
	return "could not read the file: " + err.Error()
}

func blank(rec []string) bool {
	for _, s := range rec {
		if strings.TrimSpace(s) != "" {
			return false
		}
	}
	return true
}

// mapHeader matches header names (case-insensitive, spaces and dashes count as underscores) to
// their position. It returns a message when a required column is missing or a name repeats.
func mapHeader(header []string) (map[string]int, string) {
	col := map[string]int{}
	var unknown []string
	for i, h := range header {
		name := strings.ToLower(strings.TrimSpace(h))
		name = strings.NewReplacer(" ", "_", "-", "_").Replace(name)
		if name == "" {
			continue
		}
		if !contains(ImportColumns, name) {
			unknown = append(unknown, strconv.Quote(strings.TrimSpace(h)))
			continue
		}
		if _, dup := col[name]; dup {
			return nil, fmt.Sprintf("column %q appears twice in the header", name)
		}
		col[name] = i
	}
	var missing []string
	for _, name := range ImportColumns {
		if _, ok := col[name]; !ok && !contains(optionalColumns, name) {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		msg := "the header is missing: " + strings.Join(missing, ", ")
		if len(unknown) > 0 {
			msg += " (unrecognised columns: " + strings.Join(unknown, ", ") + ")"
		}
		return nil, msg
	}
	return col, ""
}

// noPictureYet stands in for a linked picture while the other columns are checked.
const noPictureYet = "00000000000000000000000000000000"

// buildContent turns one record into a question and the link to its picture, if it has one, or says what is wrong.
func buildContent(rec []string, col map[string]int) (Content, string, []string) {
	get := func(name string) string {
		if i, ok := col[name]; ok && i < len(rec) {
			return rec[i]
		}
		return ""
	}
	var problems []string
	pic, link := get("picture"), ""
	if picture.IsLink(pic) {
		pic, link = noPictureYet, strings.TrimSpace(pic)
	}
	c := Content{
		Category:   get("category"),
		Difficulty: strings.ToLower(strings.TrimSpace(get("difficulty"))),
		Picture:    pic, // a country code for a built-in flag, or a picture's key
		Text:       Localized{get("text_en"), get("text_am")},
		Fact:       Localized{get("fact_en"), get("fact_am")},
		Choices: [4]Localized{
			{get("correct_en"), get("correct_am")},
			{get("wrong1_en"), get("wrong1_am")},
			{get("wrong2_en"), get("wrong2_am")},
			{get("wrong3_en"), get("wrong3_am")},
		},
	}
	switch strings.ToLower(strings.TrimSpace(get("daily"))) {
	case "", "false", "no", "n", "0":
	case "true", "yes", "y", "1":
		c.Daily = true
	default:
		problems = append(problems, `daily must be true, false, yes, no, 1 or 0`)
	}
	// Tags are separated by | or ; so the CSV's own commas stay free.
	c.Tags = strings.FieldsFunc(get("tags"), func(r rune) bool { return r == '|' || r == ';' })
	c.GroupID = get("group_id")
	if v := strings.TrimSpace(get("expires_at")); v != "" {
		t, err := time.Parse(time.DateOnly, v)
		if err != nil {
			problems = append(problems, "expires_at must be a date like 2026-12-31")
		} else {
			end := t.Add(24*time.Hour - time.Second)
			c.ExpiresAt = &end
		}
	}
	c.Normalize()
	if err := c.Validate(); err != nil {
		var apiErr *httpx.Error
		msg := err.Error()
		if errors.As(err, &apiErr) {
			msg = apiErr.Message
		}
		parts := strings.Split(msg, "; ")
		sort.Strings(parts)
		for _, p := range parts {
			problems = append(problems, columnWords(p))
		}
	}
	if link != "" {
		c.Picture = ""
	}
	return c, link, problems
}

var (
	choiceField  = regexp.MustCompile(`choices\[(\d)\]\.(en|am)`)
	choiceRepeat = regexp.MustCompile(`choices\[(\d)\] repeats`)
	dottedField  = regexp.MustCompile(`\b(text|fact)\.(en|am)\b`)
)

func choiceColumn(i string) string {
	if i == "0" {
		return "correct"
	}
	return "wrong" + i
}

// columnWords rewrites a validation message in terms of CSV columns ("choices[2].am" → "wrong2_am").
func columnWords(msg string) string {
	msg = choiceField.ReplaceAllStringFunc(msg, func(s string) string {
		m := choiceField.FindStringSubmatch(s)
		return choiceColumn(m[1]) + "_" + m[2]
	})
	msg = choiceRepeat.ReplaceAllStringFunc(msg, func(s string) string {
		return choiceColumn(choiceRepeat.FindStringSubmatch(s)[1]) + " repeats"
	})
	return dottedField.ReplaceAllString(msg, "${1}_${2}")
}

// checkRows finds problems that need the database: unknown categories and questions already in the bank.
// It also catches the same question twice in one file.
func checkRows(ctx context.Context, q db.Querier, rows []ImportRow) ([]RowError, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	known := map[string]bool{}
	cats, err := q.Query(ctx, `SELECT id FROM categories`)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(cats, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		known[id] = true
	}

	// The same words about another picture are another question: every flag question asks the same thing.
	texts := make([]string, len(rows))
	keys := make([]string, len(rows))
	for i, r := range rows {
		texts[i] = strings.ToLower(r.Text.En)
		keys[i] = texts[i] + "\n" + r.Picture
	}
	found, err := q.Query(ctx, `SELECT DISTINCT lower(text->>'en') || chr(10) || picture FROM questions
		WHERE lower(text->>'en') = ANY($1)`, texts)
	if err != nil {
		return nil, err
	}
	existing, err := pgx.CollectRows(found, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	inBank := map[string]bool{}
	for _, k := range existing {
		inBank[k] = true
	}

	var errs []RowError
	firstSeen := map[string]int{}
	for i, r := range rows {
		if !known[r.Category] {
			errs = append(errs, RowError{r.Row, "unknown category " + strconv.Quote(r.Category)})
		}
		if err := checkPicture(ctx, q, r.Picture); err != nil {
			var apiErr *httpx.Error
			if !errors.As(err, &apiErr) {
				return nil, err
			}
			errs = append(errs, RowError{r.Row, apiErr.Message})
		}
		if inBank[keys[i]] {
			errs = append(errs, RowError{r.Row, "a question with this text (text_en) is already in the bank"})
		} else if first, dup := firstSeen[keys[i]]; dup {
			errs = append(errs, RowError{r.Row, fmt.Sprintf("same text_en as row %d", first)})
		} else {
			firstSeen[keys[i]] = r.Row
		}
	}
	return errs, nil
}

func sortErrors(errs []RowError) []RowError {
	sort.SliceStable(errs, func(i, j int) bool { return errs[i].Row < errs[j].Row })
	if errs == nil {
		return []RowError{}
	}
	return errs
}

// fetchPictures downloads the pictures of the rows that name a web link. It returns the rows that have their picture, or
// need none, and a problem for each of the others. A check downloads them too: only then is it known that they work.
func (s *Service) fetchPictures(ctx context.Context, actor auth.Principal, rows []ImportRow) ([]ImportRow, []RowError) {
	var links []string
	for _, r := range rows {
		if r.Link != "" {
			links = append(links, r.Link)
		}
	}
	if len(links) == 0 {
		return rows, nil
	}
	ctx, cancel := context.WithTimeout(ctx, importLinkTime)
	defer cancel()
	keys, problems := s.Links.SaveLinks(ctx, s.pool, actor.UserID, links)
	var ok []ImportRow
	var errs []RowError
	for _, r := range rows {
		if err := problems[r.Link]; err != nil {
			msg := "could not save the picture: try again"
			var apiErr *httpx.Error
			if errors.As(err, &apiErr) {
				msg = apiErr.Message
			}
			errs = append(errs, RowError{r.Row, msg})
			continue
		}
		if r.Link != "" {
			r.Picture = keys[r.Link]
		}
		ok = append(ok, r)
	}
	return ok, errs
}

// Import checks a CSV upload and, unless dryRun is set or anything is wrong, creates every row as a
// draft in one transaction, in the live pool poolID unless that is 0. The returned report says what
// happened; an error means a server fault or an unknown pool.
func (s *Service) Import(ctx context.Context, actor auth.Principal, data io.Reader, dryRun bool, poolID int64) (*ImportReport, error) {
	rows, errs := ParseCSV(data)
	if poolID != 0 {
		if _, err := s.Pool(ctx, poolID); err != nil {
			return nil, err
		}
	}
	rep := &ImportReport{Rows: len(rows) + countRowErrors(errs), DryRun: dryRun}
	for _, r := range rows {
		if poolID != 0 && r.Daily {
			errs = append(errs, RowError{r.Row, "daily must be no: these questions are for a live pool"})
		}
	}
	rows, noPicture := s.fetchPictures(ctx, actor, rows)
	errs = append(errs, noPicture...)

	if dryRun {
		more, err := checkRows(ctx, s.pool, rows)
		if err != nil {
			return nil, err
		}
		rep.Errors = sortErrors(append(errs, more...))
		return rep, nil
	}

	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		// The same lock Create takes, so ids and ord stay unique and the duplicate check sees every insert.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7301956)`); err != nil {
			return err
		}
		more, err := checkRows(ctx, tx, rows)
		if err != nil {
			return err
		}
		if errs = append(errs, more...); len(errs) > 0 {
			return nil
		}
		if poolID != 0 {
			if _, err := lockPool(ctx, tx, poolID); err != nil {
				return err
			}
		}
		for _, r := range rows {
			q, err := insertDraft(ctx, tx, actor, r.Content, "csv import")
			if err == nil && poolID != 0 {
				err = s.putInPool(ctx, tx, actor, poolID, q.ID)
			}
			if err != nil {
				return fmt.Errorf("row %d: %w", r.Row, err)
			}
		}
		rep.Created = len(rows)
		return nil
	})
	if err != nil {
		return nil, err
	}
	rep.Errors = sortErrors(errs)
	return rep, nil
}

// countRowErrors counts the questions that failed, not the file-level problems.
func countRowErrors(errs []RowError) int {
	seen := map[int]bool{}
	for _, e := range errs {
		if e.Row > 0 {
			seen[e.Row] = true
		}
	}
	return len(seen)
}
