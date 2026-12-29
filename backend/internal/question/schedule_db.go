package question

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// advisory lock that serialises every change to the schedule.
const scheduleLock = 7301957

// eligible is the questions a daily set on $1 (a day) may use: published, reserved for the Daily
// Challenge, not reserved for Live Rooms, not in a hidden category, not expired by then, and not already in
// another set from $2 (today) onwards.
const eligible = `q.status = 'published' AND q.daily_eligible
	AND (q.expires_at IS NULL OR (q.expires_at AT TIME ZONE 'UTC')::date >= $1::text::date)
	AND NOT EXISTS (SELECT 1 FROM daily_sets d WHERE d.day <> $1::text::date AND d.day >= $2::text::date
		AND d.items @> jsonb_build_array(jsonb_build_object('questionId', q.id)))
	AND ` + notPooled + ` AND ` + NotHidden

const levelExpr = LevelSQL

func (s *Service) loadCands(ctx context.Context, q db.Querier, day string) ([]DailyCand, error) {
	rows, err := q.Query(ctx, `SELECT q.id, coalesce(q.group_id, q.id), q.category_id, `+levelExpr+`,
			coalesce(q.tags[1], ''), coalesce(q.last_daily_day::text, '')
		FROM questions q WHERE `+eligible+` ORDER BY q.ord`, day, s.Today())
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (DailyCand, error) {
		var c DailyCand
		err := row.Scan(&c.ID, &c.SeenKey, &c.Category, &c.Level, &c.Subtopic, &c.LastDay)
		return c, err
	})
}

func itemsOf(cands []DailyCand) []DailyItem {
	out := make([]DailyItem, len(cands))
	for i, c := range cands {
		out[i] = DailyItem{QuestionID: c.ID}
	}
	return out
}

// horizonLeft is how many days of the week, this one included, the unscheduled questions still have to
// last: 7 for today, 1 for the last day of the week and for any day outside it. Auto-fill uses it to
// spread thin categories over the week.
func (s *Service) horizonLeft(day string) int {
	today, _ := time.Parse(time.DateOnly, s.Today())
	d, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return 1
	}
	return max(ScheduleDays-int(d.Sub(today).Hours()/24), 1)
}

// --- Admin -----------------------------------------------------------------------------------

type PreviewItem struct {
	Level    string    `json:"level"`
	Question *Question `json:"question"`
}

// DayView is one day of the schedule. Status is empty (nothing picked yet), draft (being picked, or
// waiting to be approved) or approved (the only status players can play).
type DayView struct {
	Day        string        `json:"day"`
	Number     int           `json:"number"`
	Status     string        `json:"status"`
	Frozen     bool          `json:"frozen"` // already played or past: it won't change
	Attempts   int           `json:"attempts"`
	Target     int           `json:"target"` // how many questions a day should have (the setting)
	Mix        []LevelCount  `json:"mix"`    // how many of each level the target aims for
	Warnings   []Warning     `json:"warnings"`
	BuiltAt    *time.Time    `json:"builtAt"`
	ApprovedBy *int64        `json:"approvedBy"`
	ApprovedAt *time.Time    `json:"approvedAt"`
	Items      []PreviewItem `json:"items"`
}

// A day is frozen once it is in the past or someone has started playing it.
func (s *Service) dayFrozen(ctx context.Context, q db.Querier, day string) (frozen bool, attempts int, err error) {
	if err = q.QueryRow(ctx, `SELECT count(*) FROM daily_attempts WHERE day = $1::text::date`, day).Scan(&attempts); err != nil {
		return
	}
	return day < s.Today() || attempts > 0, attempts, nil
}

func parseDay(day string) error {
	if _, err := time.Parse(time.DateOnly, day); err != nil {
		return httpx.BadRequest("day_invalid", "day must be YYYY-MM-DD")
	}
	return nil
}

type setRow struct {
	status     string
	builtAt    time.Time
	approvedBy *int64
	approvedAt *time.Time
	warnings   []Warning
}

func loadSetRow(ctx context.Context, q db.Querier, day string) (*setRow, error) {
	var r setRow
	var w []byte
	err := q.QueryRow(ctx, `SELECT status, built_at, approved_by, approved_at, warnings FROM daily_sets WHERE day = $1::text::date`, day).
		Scan(&r.status, &r.builtAt, &r.approvedBy, &r.approvedAt, &w)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(w, &r.warnings)
	return &r, err
}

// PreviewDay shows a day with its questions. Warnings are worked out afresh, so a question retired since
// the set was picked shows up. A day nobody has picked for is empty.
func (s *Service) PreviewDay(ctx context.Context, day string) (*DayView, error) {
	if err := parseDay(day); err != nil {
		return nil, err
	}
	target, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	v := &DayView{Day: day, Number: DailyNumber(day), Status: "empty", Target: target, Mix: DailyMixFor(target),
		Items: []PreviewItem{}, Warnings: []Warning{}}
	if v.Frozen, v.Attempts, err = s.dayFrozen(ctx, s.pool, day); err != nil {
		return nil, err
	}
	row, err := loadSetRow(ctx, s.pool, day)
	if err != nil || row == nil {
		return v, err
	}
	v.Status, v.BuiltAt, v.ApprovedBy, v.ApprovedAt = row.status, &row.builtAt, row.approvedBy, row.approvedAt
	set, err := storedSet(ctx, s.pool, day)
	if err != nil {
		return nil, err
	}
	ids := make([]string, len(set))
	for i, it := range set {
		ids[i] = it.QuestionID
	}
	return v, s.fillDay(ctx, v, ids)
}

// fillDay loads the questions of a day and works out its warnings.
func (s *Service) fillDay(ctx context.Context, v *DayView, ids []string) error {
	qs, err := getQuestions(ctx, s.pool, ids)
	if err != nil {
		return err
	}
	rows, err := s.pool.Query(ctx, `SELECT q.id FROM questions q WHERE q.id = ANY($1) AND NOT `+NotHidden, ids)
	if err != nil {
		return err
	}
	hidden, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	var cands []DailyCand
	for _, id := range ids {
		q := qs[id]
		if q == nil {
			continue
		}
		v.Items = append(v.Items, PreviewItem{Level: q.EffectiveLevel(), Question: q})
		last := ""
		if q.LastDailyDay != nil {
			last = *q.LastDailyDay
		}
		cands = append(cands, DailyCand{ID: q.ID, SeenKey: q.SeenKey(), Category: q.Category, Level: q.EffectiveLevel(),
			Subtopic: q.Subtopic(), LastDay: last})
		switch {
		case q.Status != StatusPublished:
			v.Warnings = append(v.Warnings, Warning{"retired", fmt.Sprintf("%s is %s", q.ID, q.Status), q.ID})
		case q.ExpiresAt != nil && v.Day > q.ExpiresAt.UTC().Format(time.DateOnly):
			v.Warnings = append(v.Warnings, Warning{"expired", fmt.Sprintf("%s expires before this day", q.ID), q.ID})
		case slices.Contains(hidden, q.ID):
			v.Warnings = append(v.Warnings, Warning{"hidden", fmt.Sprintf("%s is in a hidden category", q.ID), q.ID})
		}
	}
	// A question that has already played on this very day is its own last use, not a reuse.
	for i := range cands {
		if cands[i].LastDay == v.Day {
			cands[i].LastDay = ""
		}
	}
	v.Warnings = mergeWarnings(CheckDaily(v.Day, cands, v.Target), v.Warnings)
	return nil
}

// mergeWarnings puts the day's own warnings first. The result is never nil: CheckDaily returns nil for a
// healthy day, and a nil slice is sent as `null`, which the admin portal can't read (it uses warnings.length).
func mergeWarnings(checks, found []Warning) []Warning {
	return append(append([]Warning{}, checks...), found...)
}

// ScheduleRow is a day in the schedule list.
type ScheduleRow struct {
	Day      string    `json:"day"`
	Number   int       `json:"number"`
	Status   string    `json:"status"` // empty | draft | approved
	Playable bool      `json:"playable"`
	Frozen   bool      `json:"frozen"`
	Attempts int       `json:"attempts"`
	Count    int       `json:"count"`  // questions picked so far
	Target   int       `json:"target"` // questions wanted
	Warnings []Warning `json:"warnings"`
}

// Schedule lists every day from `from` to `to` (inclusive, at most 31 days), including the ones nobody
// has picked for yet. It defaults to today for a week.
func (s *Service) Schedule(ctx context.Context, from, to string) ([]ScheduleRow, error) {
	if from == "" {
		from = s.Today()
	}
	if to == "" {
		t, _ := time.Parse(time.DateOnly, from)
		to = t.AddDate(0, 0, ScheduleDays-1).Format(time.DateOnly)
	}
	if err := errors.Join(parseDay(from), parseDay(to)); err != nil {
		return nil, httpx.BadRequest("day_invalid", "from and to must be YYYY-MM-DD")
	}
	start, _ := time.Parse(time.DateOnly, from)
	end, _ := time.Parse(time.DateOnly, to)
	if end.Before(start) || end.Sub(start) > 30*24*time.Hour {
		return nil, httpx.BadRequest("range_invalid", "to must not be before from, and the range is at most 31 days")
	}
	target, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}

	byDay := map[string]ScheduleRow{}
	rows, err := s.pool.Query(ctx, `SELECT d.day::text, d.status, jsonb_array_length(d.items), d.warnings,
			(SELECT count(*) FROM daily_attempts a WHERE a.day = d.day)
		FROM daily_sets d WHERE d.day BETWEEN $1::text::date AND $2::text::date`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var r ScheduleRow
		var w []byte
		if err := rows.Scan(&r.Day, &r.Status, &r.Count, &w, &r.Attempts); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(w, &r.Warnings)
		byDay[r.Day] = r
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	today := s.Today()
	out := []ScheduleRow{}
	for d := start; !d.After(end); d = d.AddDate(0, 0, 1) {
		day := d.Format(time.DateOnly)
		r, ok := byDay[day]
		if !ok {
			r = ScheduleRow{Day: day, Status: "empty"}
		}
		if r.Warnings == nil {
			r.Warnings = []Warning{}
		}
		r.Number, r.Target = DailyNumber(day), target
		r.Playable = r.Status == "approved"
		r.Frozen = day < today || r.Attempts > 0
		out = append(out, r)
	}
	return out, nil
}

var errFrozen = httpx.Conflict("day_frozen", "that day has been played or is over, so it can't change")

// ReplaceDay sets a day's questions by hand: anything from none to the day's target. It stays a draft
// until someone approves it, and an empty list clears the day.
func (s *Service) ReplaceDay(ctx context.Context, day string, ids []string) (*DayView, error) {
	if err := parseDay(day); err != nil {
		return nil, err
	}
	target, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	// A day that already has more than the target (the setting was lowered after it was filled) may shrink or
	// be reordered, so it can be trimmed one question at a time; it can never grow past what it has.
	current, err := storedSet(ctx, s.pool, day)
	if err != nil {
		return nil, err
	}
	if limit := max(target, len(current)); len(ids) > limit {
		return nil, httpx.BadRequest("daily_size", fmt.Sprintf("a daily set has at most %d questions", limit))
	}
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, scheduleLock); err != nil {
			return err
		}
		if frozen, _, err := s.dayFrozen(ctx, tx, day); err != nil {
			return err
		} else if frozen {
			return errFrozen
		}
		if len(ids) == 0 {
			_, err := tx.Exec(ctx, `DELETE FROM daily_sets WHERE day = $1::text::date`, day)
			return err
		}
		ok, err := s.loadCands(ctx, tx, day)
		if err != nil {
			return err
		}
		allowed := map[string]DailyCand{}
		for _, c := range ok {
			allowed[c.ID] = c
		}
		keys := map[string]string{}
		picked := make([]DailyCand, len(ids))
		for i, id := range ids {
			c, fine := allowed[id]
			if !fine {
				return s.whyNotEligible(ctx, tx, day, id)
			}
			if other, dup := keys[c.SeenKey]; dup {
				return httpx.BadRequest("daily_duplicate", fmt.Sprintf("%s and %s are the same question", other, id))
			}
			keys[c.SeenKey] = id
			picked[i] = c
		}
		return s.saveDraft(ctx, tx, day, picked)
	})
	if err != nil {
		return nil, err
	}
	return s.refreshWarnings(ctx, day)
}

// saveDraft stores a day's picks as a draft, clearing any approval.
func (s *Service) saveDraft(ctx context.Context, tx pgx.Tx, day string, picked []DailyCand) error {
	set, _ := json.Marshal(itemsOf(picked))
	_, err := tx.Exec(ctx, `INSERT INTO daily_sets (day, items, status, built_at, warnings)
		VALUES ($1::text::date, $2, 'draft', $3, '[]')
		ON CONFLICT (day) DO UPDATE SET items = $2, status = 'draft', approved_by = NULL, approved_at = NULL, built_at = $3`,
		day, set, s.now())
	return err
}

// whyNotEligible explains why a question can't go in a day's set.
func (s *Service) whyNotEligible(ctx context.Context, q db.Querier, day, id string) error {
	var status string
	var daily, pooled, hidden bool
	err := q.QueryRow(ctx, `SELECT q.status, q.daily_eligible, NOT `+notPooled+`, NOT `+NotHidden+` FROM questions q WHERE q.id = $1`, id).
		Scan(&status, &daily, &pooled, &hidden)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return httpx.BadRequest("daily_invalid", fmt.Sprintf("%s doesn't exist", id))
	case err != nil:
		return err
	case status != StatusPublished:
		return httpx.BadRequest("daily_invalid", fmt.Sprintf("%s isn't published", id))
	case hidden:
		return httpx.BadRequest("daily_invalid", fmt.Sprintf("%s is in a hidden category", id))
	case pooled:
		return httpx.BadRequest("daily_invalid", fmt.Sprintf("%s is in a live question pool", id))
	case !daily:
		return httpx.BadRequest("daily_invalid", fmt.Sprintf("%s isn't reserved for the Daily Challenge", id))
	}
	var other string
	err = q.QueryRow(ctx, `SELECT day::text FROM daily_sets d WHERE d.day <> $1::text::date AND d.day >= $2::text::date
		AND d.items @> jsonb_build_array(jsonb_build_object('questionId', $3::text)) LIMIT 1`, day, s.Today(), id).Scan(&other)
	if err == nil {
		return httpx.Conflict("already_scheduled", fmt.Sprintf("%s is already in the set for %s", id, other))
	}
	return httpx.BadRequest("daily_invalid", fmt.Sprintf("%s has expired", id))
}

// refreshWarnings recomputes and stores a day's warnings, and returns the day.
func (s *Service) refreshWarnings(ctx context.Context, day string) (*DayView, error) {
	v, err := s.PreviewDay(ctx, day)
	if err != nil {
		return nil, err
	}
	w, _ := json.Marshal(v.Warnings)
	_, err = s.pool.Exec(ctx, `UPDATE daily_sets SET warnings = $2 WHERE day = $1::text::date`, day, w)
	return v, err
}

// ApproveDay marks a day as reviewed, which is what makes it playable. It needs a full day of questions
// that are all still eligible.
func (s *Service) ApproveDay(ctx context.Context, actor auth.Principal, day string) (*DayView, error) {
	if err := parseDay(day); err != nil {
		return nil, err
	}
	if day < s.Today() {
		return nil, errFrozen
	}
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, scheduleLock); err != nil {
			return err
		}
		row, err := loadSetRow(ctx, tx, day)
		if err != nil {
			return err
		}
		if row == nil {
			return httpx.NotFound("nothing is picked for that day yet")
		}
		set, err := storedSet(ctx, tx, day)
		if err != nil {
			return err
		}
		target, err := DailyTarget(ctx, tx)
		if err != nil {
			return err
		}
		if row.status != "approved" && len(set) != target {
			return httpx.BadRequest("daily_incomplete", fmt.Sprintf("a day needs %d questions to be approved, it has %d", target, len(set)))
		}
		ok, err := s.loadCands(ctx, tx, day)
		if err != nil {
			return err
		}
		allowed := map[string]bool{}
		for _, c := range ok {
			allowed[c.ID] = true
		}
		for _, it := range set {
			if !allowed[it.QuestionID] {
				return s.whyNotEligible(ctx, tx, day, it.QuestionID)
			}
		}
		_, err = tx.Exec(ctx, `UPDATE daily_sets SET status = 'approved', approved_by = $2, approved_at = $3
			WHERE day = $1::text::date`, day, actor.UserID, s.now())
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.PreviewDay(ctx, day)
}

// autofill completes one day to target questions, keeping whatever is already picked, and saves it as a
// draft. It reports whether it changed anything. The caller holds the schedule lock and has checked that
// the day isn't frozen or approved.
func (s *Service) autofill(ctx context.Context, tx pgx.Tx, day string, target int) (bool, error) {
	cands, err := s.loadCands(ctx, tx, day)
	if err != nil {
		return false, err
	}
	set, err := storedSet(ctx, tx, day)
	if err != nil {
		return false, err
	}
	byID := map[string]DailyCand{}
	for _, c := range cands {
		byID[c.ID] = c
	}
	var keep []DailyCand
	kept := map[string]bool{}
	for _, it := range set {
		if c, ok := byID[it.QuestionID]; ok { // a question that is no longer eligible is dropped
			keep = append(keep, c)
			kept[c.ID] = true
		}
	}
	if len(keep) >= target {
		return false, nil
	}
	var pool []DailyCand
	for _, c := range cands {
		if !kept[c.ID] {
			pool = append(pool, c)
		}
	}
	picked := BuildDaily(pool, keep, target, seeded("daily:"+day), s.horizonLeft(day))
	if len(picked) == len(keep) {
		return false, nil // nothing left to add
	}
	return true, s.saveDraft(ctx, tx, day, picked)
}

// notAutofillable says why a day can't be filled in: it is over or played, or an editor already approved it.
func (s *Service) notAutofillable(ctx context.Context, q db.Querier, day string) error {
	if frozen, _, err := s.dayFrozen(ctx, q, day); err != nil {
		return err
	} else if frozen {
		return errFrozen
	}
	if row, err := loadSetRow(ctx, q, day); err != nil {
		return err
	} else if row != nil && row.status == "approved" {
		return httpx.Conflict("day_approved", "an approved day isn't auto-filled; clear it first to start over")
	}
	return nil
}

// AutofillDay is the editor's opt-in shortcut: it fills the empty places of one day, keeping what they
// picked. The result is a draft they still review and approve.
func (s *Service) AutofillDay(ctx context.Context, day string) (*DayView, error) {
	if err := parseDay(day); err != nil {
		return nil, err
	}
	target, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, scheduleLock); err != nil {
			return err
		}
		if err := s.notAutofillable(ctx, tx, day); err != nil {
			return err
		}
		_, err := s.autofill(ctx, tx, day, target)
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.refreshWarnings(ctx, day)
}

// AutofillWeek does the same for every day from `from` to `to` that is still open, in date order, so no
// question lands in two days and thin categories are spread over the week. Approved and played days are
// left alone. It returns the schedule.
func (s *Service) AutofillWeek(ctx context.Context, from, to string) ([]ScheduleRow, error) {
	rows, err := s.Schedule(ctx, from, to) // validates the range and gives the days in order
	if err != nil {
		return nil, err
	}
	target, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		if r.Frozen || r.Status == "approved" {
			continue
		}
		err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, scheduleLock); err != nil {
				return err
			}
			_, err := s.autofill(ctx, tx, r.Day, target)
			return err
		})
		if err != nil {
			return nil, err
		}
		if _, err := s.refreshWarnings(ctx, r.Day); err != nil {
			return nil, err
		}
	}
	return s.Schedule(ctx, from, to)
}

// Candidate is a question an editor could add to a day.
type Candidate struct {
	*Question
	// Released is true when the question has been in category play since its last daily day.
	Released bool `json:"released"`
	// PlayersSeen is how many players have already met it (or a duplicate of it).
	PlayersSeen int `json:"playersSeen"`
}

// CandidateList is a page of candidates with what is left at each level, and how many more are
// waiting for review before they can be picked.
type CandidateList struct {
	Questions []Candidate    `json:"questions"`
	Total     int            `json:"total"`
	Page      int            `json:"page"`
	Counts    map[string]int `json:"counts"`  // available by level, whatever the filters
	Pending   int            `json:"pending"` // reserved for daily but not published yet
}

const candidatePage = 30

// Candidates lists the daily reserve that could go in a day: reserved, published, not expired, and not in
// another upcoming day or this one. Never-used and longest-unused questions come first. q searches the
// text and the id.
func (s *Service) Candidates(ctx context.Context, day, level, category, q string, page int) (*CandidateList, error) {
	if err := parseDay(day); err != nil {
		return nil, err
	}
	if page < 1 {
		page = 1
	}
	today := s.Today()
	notInDay := `NOT EXISTS (SELECT 1 FROM daily_sets d WHERE d.day = $1::text::date
		AND d.items @> jsonb_build_array(jsonb_build_object('questionId', q.id)))`
	filters := `AND ($3 = '' OR ` + levelExpr + ` = $3) AND ($4 = '' OR q.category_id = $4)
		AND ($5 = '' OR q.id = $5 OR q.text->>'en' ILIKE '%' || $5 || '%' OR q.text->>'am' ILIKE '%' || $5 || '%')`
	q = strings.TrimSpace(q)

	out := &CandidateList{Page: page, Questions: []Candidate{}, Counts: map[string]int{"easy": 0, "medium": 0, "hard": 0}}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM questions q WHERE `+eligible+` AND `+notInDay+` `+filters,
		day, today, level, category, q).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `SELECT `+questionCols+`,
			(q.last_daily_day IS NOT NULL AND q.last_daily_day <= $2::text::date - $8::int),
			(SELECT count(*) FROM player_seen ps WHERE ps.seen_key = coalesce(q.group_id, q.id))
		FROM questions q WHERE `+eligible+` AND `+notInDay+` `+filters+`
		ORDER BY q.last_daily_day NULLS FIRST, q.ord LIMIT $6 OFFSET $7`,
		day, today, level, category, q, candidatePage, (page-1)*candidatePage, ReleaseDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c Candidate
		question, err := scanQuestionExtra(rows, &c.Released, &c.PlayersSeen)
		if err != nil {
			return nil, err
		}
		c.Question = question
		out.Questions = append(out.Questions, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	counts, err := s.pool.Query(ctx, `SELECT `+levelExpr+`, count(*) FROM questions q WHERE `+eligible+` AND `+notInDay+` GROUP BY 1`, day, today)
	if err != nil {
		return nil, err
	}
	defer counts.Close()
	for counts.Next() {
		var lvl string
		var n int
		if err := counts.Scan(&lvl, &n); err != nil {
			return nil, err
		}
		out.Counts[lvl] = n
	}
	if err := counts.Err(); err != nil {
		return nil, err
	}
	counts.Close()
	err = s.pool.QueryRow(ctx, `SELECT count(*) FROM questions WHERE daily_eligible AND status IN ('draft', 'in_review')`).Scan(&out.Pending)
	return out, err
}
