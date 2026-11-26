package question

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

const (
	// QuestionTime, PointsCorrect and MaxSpeedBonus match app/src/lib/scoring.ts.
	QuestionTime  = 15 * time.Second
	PointsCorrect = 100
	MaxSpeedBonus = 50
	// AnswerGrace covers network delay: an answer this much past the limit still counts.
	AnswerGrace = 1500 * time.Millisecond

	// LaunchDay is the first Daily Challenge; the share card's number counts from it (clock.ts).
	LaunchDay = "2026-11-01"
)

// ScoreAnswer is scoreAnswer() from app/src/lib/scoring.ts: 100 for a correct answer plus a
// speed bonus capped at 50, so accuracy always outweighs speed.
func ScoreAnswer(correct bool, elapsed, limit time.Duration) int {
	if !correct {
		return 0
	}
	remaining := min(max(limit-elapsed, 0), limit)
	return PointsCorrect + int(math.Round(float64(MaxSpeedBonus)*float64(remaining)/float64(limit)))
}

// Today is the Daily Challenge day: the calendar day in DAILY_TZ (EAT), which resets at local midnight.
func (s *Service) Today() string { return s.now().In(s.tz).Format(time.DateOnly) }

func DailyNumber(day string) int {
	a, _ := time.Parse(time.DateOnly, LaunchDay)
	b, _ := time.Parse(time.DateOnly, day)
	return int(b.Sub(a).Hours()/24) + 1
}

// dailySet returns the day's questions, picking and freezing them the first time the day is asked for.
func (s *Service) dailySet(ctx context.Context, day string) ([]DailyItem, error) {
	items, err := storedSet(ctx, s.pool, day)
	if err != nil || items != nil {
		return items, err
	}
	pool, err := s.dailyPool(ctx)
	if err != nil {
		return nil, err
	}
	set := pickDaily(day, pool)
	if len(set) == 0 {
		return nil, httpx.NewError(http.StatusServiceUnavailable, "no_questions", "the daily question pool is empty")
	}
	b, _ := json.Marshal(set)
	if _, err := s.pool.Exec(ctx, `INSERT INTO daily_sets (day, items) VALUES ($1::text::date, $2)
		ON CONFLICT (day) DO NOTHING`, day, b); err != nil {
		return nil, err
	}
	// Re-read: another request may have frozen the day first.
	return storedSet(ctx, s.pool, day)
}

func storedSet(ctx context.Context, q db.Querier, day string) ([]DailyItem, error) {
	var b []byte
	err := q.QueryRow(ctx, `SELECT items FROM daily_sets WHERE day = $1::text::date`, day).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var items []DailyItem
	return items, json.Unmarshal(b, &items)
}

// dailyPool is the published, daily-eligible questions in bank order (the order pickDaily depends on).
func (s *Service) dailyPool(ctx context.Context) ([]poolItem, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, difficulty FROM questions
		WHERE status = 'published' AND daily_eligible ORDER BY ord`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[poolItem])
}

// --- Player flow -----------------------------------------------------------------------------

// ServedQuestion is what a player sees: the text and the choices in display order, never the answer.
type ServedQuestion struct {
	Idx         int          `json:"idx"`
	Total       int          `json:"total"`
	QuestionID  string       `json:"questionId"`
	Category    string       `json:"category"`
	Difficulty  string       `json:"difficulty"`
	Text        Localized    `json:"text"`
	Choices     [4]Localized `json:"choices"`
	ServedAt    time.Time    `json:"servedAt"`
	TimeLimitMs int          `json:"timeLimitMs"`
	RemainingMs int          `json:"remainingMs"`
}

type AnswerMark struct {
	Idx    int    `json:"idx"`
	Mark   string `json:"mark"`
	Points int    `json:"points"`
}

type DailyState struct {
	Day         string          `json:"day"`
	Number      int             `json:"number"`
	Total       int             `json:"total"`
	TimeLimitMs int             `json:"timeLimitMs"`
	Status      string          `json:"status"` // not_started | in_progress | finished
	Score       int             `json:"score"`
	Correct     int             `json:"correct"`
	Answers     []AnswerMark    `json:"answers"`
	Current     *ServedQuestion `json:"current"` // the question waiting for an answer, if any
}

type attemptRow struct {
	ID       int64
	Day      string
	Score    int
	Correct  int
	Finished bool
}

func lockAttempt(ctx context.Context, tx pgx.Tx, userID int64, day string) (*attemptRow, error) {
	var a attemptRow
	err := tx.QueryRow(ctx, `SELECT id, day::text, score, correct, finished_at IS NOT NULL FROM daily_attempts
		WHERE user_id = $1 AND day = $2::text::date FOR UPDATE`, userID, day).
		Scan(&a.ID, &a.Day, &a.Score, &a.Correct, &a.Finished)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &a, err
}

type answerRow struct {
	Idx        int
	QuestionID string
	ServedAt   time.Time
	Answered   bool
	Mark       *string
	Points     int
}

func answerRows(ctx context.Context, q db.Querier, attemptID int64) ([]answerRow, error) {
	rows, err := q.Query(ctx, `SELECT idx, question_id, served_at, answered_at IS NOT NULL, mark, points
		FROM daily_answers WHERE attempt_id = $1 ORDER BY idx`, attemptID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[answerRow])
}

func (s *Service) State(ctx context.Context, userID int64) (*DailyState, error) {
	day := s.Today()
	set, err := s.dailySet(ctx, day)
	if err != nil {
		return nil, err
	}
	st := &DailyState{Day: day, Number: DailyNumber(day), Total: len(set), TimeLimitMs: int(s.limit.Milliseconds()),
		Status: "not_started", Answers: []AnswerMark{}}
	var a attemptRow
	err = s.pool.QueryRow(ctx, `SELECT id, day::text, score, correct, finished_at IS NOT NULL FROM daily_attempts
		WHERE user_id = $1 AND day = $2::text::date`, userID, day).Scan(&a.ID, &a.Day, &a.Score, &a.Correct, &a.Finished)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return nil, err
	}
	st.Status, st.Score, st.Correct = "in_progress", a.Score, a.Correct
	if a.Finished {
		st.Status = "finished"
	}
	rows, err := answerRows(ctx, s.pool, a.ID)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		if r.Answered {
			st.Answers = append(st.Answers, AnswerMark{Idx: r.Idx, Mark: *r.Mark, Points: r.Points})
		} else if s.now().Sub(r.ServedAt) <= s.limit+s.grace {
			st.Current, err = s.serve(ctx, s.pool, set, r.Idx, r.ServedAt)
			if err != nil {
				return nil, err
			}
		}
	}
	return st, nil
}

type NextResult struct {
	Finished bool            `json:"finished"`
	Question *ServedQuestion `json:"question"`
	Summary  *Summary        `json:"summary"`
}

type Summary struct {
	Day     string       `json:"day"`
	Number  int          `json:"number"`
	Score   int          `json:"score"`
	Correct int          `json:"correct"`
	Total   int          `json:"total"`
	Answers []AnswerMark `json:"answers"`
}

// Next serves the next question and starts its clock. If the current one is still waiting for an
// answer it is served again with its clock still running; if its time ran out it counts as a timeout.
func (s *Service) Next(ctx context.Context, userID int64) (*NextResult, error) {
	day := s.Today()
	set, err := s.dailySet(ctx, day)
	if err != nil {
		return nil, err
	}
	var res *NextResult
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO daily_attempts (user_id, day, started_at)
			VALUES ($1, $2::text::date, $3) ON CONFLICT (user_id, day) DO NOTHING`, userID, day, s.now()); err != nil {
			return err
		}
		a, err := lockAttempt(ctx, tx, userID, day)
		if err != nil {
			return err
		}
		if a.Finished {
			sum, err := s.summary(ctx, tx, a, len(set))
			res = &NextResult{Finished: true, Summary: sum}
			return err
		}
		rows, err := answerRows(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		next := len(rows)
		if next > 0 && !rows[next-1].Answered {
			last := rows[next-1]
			if s.now().Sub(last.ServedAt) <= s.limit+s.grace {
				q, err := s.serve(ctx, tx, set, last.Idx, last.ServedAt)
				res = &NextResult{Question: q}
				return err
			}
			if err := s.recordTimeout(ctx, tx, a.ID, last); err != nil {
				return err
			}
		}
		if next >= len(set) {
			if err := s.finish(ctx, tx, a.ID); err != nil {
				return err
			}
			if a, err = lockAttempt(ctx, tx, userID, day); err != nil {
				return err
			}
			sum, err := s.summary(ctx, tx, a, len(set))
			res = &NextResult{Finished: true, Summary: sum}
			return err
		}
		servedAt := s.now()
		if _, err := tx.Exec(ctx, `INSERT INTO daily_answers (attempt_id, idx, question_id, served_at)
			VALUES ($1, $2, $3, $4)`, a.ID, next, set[next].QuestionID, servedAt); err != nil {
			return err
		}
		q, err := s.serve(ctx, tx, set, next, servedAt)
		res = &NextResult{Question: q}
		return err
	})
	return res, err
}

func (s *Service) serve(ctx context.Context, q db.Querier, set []DailyItem, idx int, servedAt time.Time) (*ServedQuestion, error) {
	item := set[idx]
	x, err := getQuestion(ctx, q, item.QuestionID, false)
	if err != nil {
		return nil, fmt.Errorf("daily question %s: %w", item.QuestionID, err)
	}
	sq := &ServedQuestion{
		Idx: idx, Total: len(set), QuestionID: x.ID, Category: x.Category, Difficulty: x.Difficulty, Text: x.Text,
		ServedAt: servedAt, TimeLimitMs: int(s.limit.Milliseconds()),
		RemainingMs: int(max(s.limit-s.now().Sub(servedAt), 0).Milliseconds()),
	}
	for i, k := range item.Order {
		sq.Choices[i] = x.Choices[k]
	}
	return sq, nil
}

func (s *Service) recordTimeout(ctx context.Context, tx pgx.Tx, attemptID int64, r answerRow) error {
	_, err := tx.Exec(ctx, `UPDATE daily_answers SET answered_at = $3, mark = 'timeout', points = 0, elapsed_ms = $4
		WHERE attempt_id = $1 AND idx = $2`, attemptID, r.Idx, r.ServedAt.Add(s.limit), s.limit.Milliseconds())
	return err
}

type AnswerResult struct {
	Idx         int       `json:"idx"`
	Mark        string    `json:"mark"`
	Pick        *int      `json:"pick"`
	CorrectPick int       `json:"correctPick"`
	Points      int       `json:"points"`
	ElapsedMs   int64     `json:"elapsedMs"`
	Fact        Localized `json:"fact"`
	Score       int       `json:"score"`
	Correct     int       `json:"correct"`
	Finished    bool      `json:"finished"`
	Summary     *Summary  `json:"summary"`
}

// Answer scores the player's pick (a display index, or nil for "time ran out") against the server's
// clock. It finds the waiting question in today's attempt or, just after midnight, yesterday's.
func (s *Service) Answer(ctx context.Context, userID int64, idx int, pick *int) (*AnswerResult, error) {
	if pick != nil && (*pick < 0 || *pick > 3) {
		return nil, httpx.BadRequest("pick_invalid", "pick must be 0 to 3 or null")
	}
	today := s.Today()
	yesterday := s.now().In(s.tz).AddDate(0, 0, -1).Format(time.DateOnly)

	var res *AnswerResult
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		var a *attemptRow
		var r *answerRow
		for _, day := range []string{today, yesterday} {
			att, err := lockAttempt(ctx, tx, userID, day)
			if err != nil {
				return err
			}
			if att == nil || att.Finished {
				continue
			}
			rows, err := answerRows(ctx, tx, att.ID)
			if err != nil {
				return err
			}
			for i := range rows {
				if rows[i].Idx == idx {
					a, r = att, &rows[i]
				}
			}
			if a != nil {
				break
			}
		}
		if a == nil {
			return httpx.Conflict("not_served", "that question isn't waiting for an answer")
		}
		if r.Answered {
			return httpx.Conflict("already_answered", "that question was already answered")
		}
		set, err := storedSet(ctx, tx, a.Day)
		if err != nil {
			return err
		}
		item := set[idx]
		x, err := getQuestion(ctx, tx, item.QuestionID, false)
		if err != nil {
			return err
		}

		now := s.now()
		elapsed := now.Sub(r.ServedAt)
		mark, points := "timeout", 0
		if pick != nil && elapsed <= s.limit+s.grace {
			correct := item.Order[*pick] == 0
			mark = "wrong"
			if correct {
				mark = "correct"
			}
			points = ScoreAnswer(correct, elapsed, s.limit)
		}
		if _, err := tx.Exec(ctx, `UPDATE daily_answers SET answered_at = $3, pick = $4, mark = $5, points = $6,
			elapsed_ms = $7 WHERE attempt_id = $1 AND idx = $2`,
			a.ID, idx, now, pick, mark, points, min(elapsed, time.Hour).Milliseconds()); err != nil {
			return err
		}
		correctN := 0
		if mark == "correct" {
			correctN = 1
		}
		if _, err := tx.Exec(ctx, `UPDATE daily_attempts SET score = score + $2, correct = correct + $3 WHERE id = $1`,
			a.ID, points, correctN); err != nil {
			return err
		}

		res = &AnswerResult{Idx: idx, Mark: mark, Pick: pick, Points: points, ElapsedMs: elapsed.Milliseconds(),
			Fact: x.Fact, Score: a.Score + points, Correct: a.Correct + correctN}
		for k, o := range item.Order {
			if o == 0 {
				res.CorrectPick = k
			}
		}
		if idx == len(set)-1 {
			if err := s.finish(ctx, tx, a.ID); err != nil {
				return err
			}
			a.Score, a.Correct = res.Score, res.Correct
			res.Finished = true
			res.Summary, err = s.summary(ctx, tx, a, len(set))
		}
		return err
	})
	return res, err
}

// Flag thresholds: answers faster than people can read the question.
const (
	flagMedianBelow = 1200 * time.Millisecond
	flagFastCorrect = 1500 * time.Millisecond
	flagFastCount   = 8
)

// flagReason returns why an attempt looks automated, or "" if it doesn't.
func flagReason(marks []string, elapsed []time.Duration) string {
	var picked []time.Duration
	fastCorrect := 0
	for i, m := range marks {
		if m == "timeout" {
			continue
		}
		picked = append(picked, elapsed[i])
		if m == "correct" && elapsed[i] < flagFastCorrect {
			fastCorrect++
		}
	}
	if fastCorrect >= flagFastCount {
		return fmt.Sprintf("%d correct answers under %s", fastCorrect, flagFastCorrect)
	}
	if len(picked) >= 5 {
		sort.Slice(picked, func(i, j int) bool { return picked[i] < picked[j] })
		med := picked[len(picked)/2]
		if len(picked)%2 == 0 {
			med = (picked[len(picked)/2-1] + picked[len(picked)/2]) / 2
		}
		if med < flagMedianBelow {
			return fmt.Sprintf("median answer time %dms", med.Milliseconds())
		}
	}
	return ""
}

func (s *Service) finish(ctx context.Context, tx pgx.Tx, attemptID int64) error {
	rows, err := tx.Query(ctx, `SELECT mark, COALESCE(elapsed_ms, 0) FROM daily_answers
		WHERE attempt_id = $1 AND answered_at IS NOT NULL ORDER BY idx`, attemptID)
	if err != nil {
		return err
	}
	var marks []string
	var elapsed []time.Duration
	for rows.Next() {
		var m string
		var ms int64
		if err := rows.Scan(&m, &ms); err != nil {
			rows.Close()
			return err
		}
		marks = append(marks, m)
		elapsed = append(elapsed, time.Duration(ms)*time.Millisecond)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	reason := flagReason(marks, elapsed)
	_, err = tx.Exec(ctx, `UPDATE daily_attempts SET finished_at = $2, flagged = $3, flag_reason = $4 WHERE id = $1`,
		attemptID, s.now(), reason != "", reason)
	return err
}

// summary is the player's view of a finished attempt. Whether it was flagged is kept from them.
func (s *Service) summary(ctx context.Context, q db.Querier, a *attemptRow, total int) (*Summary, error) {
	rows, err := answerRows(ctx, q, a.ID)
	if err != nil {
		return nil, err
	}
	sum := &Summary{Day: a.Day, Number: DailyNumber(a.Day), Score: a.Score, Correct: a.Correct, Total: total,
		Answers: []AnswerMark{}}
	for _, r := range rows {
		if r.Answered {
			sum.Answers = append(sum.Answers, AnswerMark{Idx: r.Idx, Mark: *r.Mark, Points: r.Points})
		}
	}
	return sum, nil
}

// --- Admin preview ---------------------------------------------------------------------------

type PreviewItem struct {
	Order    [4]int    `json:"order"`
	Question *Question `json:"question"`
}

type Preview struct {
	Day    string        `json:"day"`
	Number int           `json:"number"`
	Frozen bool          `json:"frozen"` // already served; it will not change
	Items  []PreviewItem `json:"items"`
}

// PreviewDay shows a day's set. A day not yet served is computed from the current pool without
// freezing it, so edits made before the day starts still count.
func (s *Service) PreviewDay(ctx context.Context, day string) (*Preview, error) {
	if _, err := time.Parse(time.DateOnly, day); err != nil {
		return nil, httpx.BadRequest("day_invalid", "day must be YYYY-MM-DD")
	}
	set, err := storedSet(ctx, s.pool, day)
	if err != nil {
		return nil, err
	}
	p := &Preview{Day: day, Number: DailyNumber(day), Frozen: set != nil, Items: []PreviewItem{}}
	if set == nil {
		pool, err := s.dailyPool(ctx)
		if err != nil {
			return nil, err
		}
		set = pickDaily(day, pool)
	}
	ids := make([]string, len(set))
	for i, it := range set {
		ids[i] = it.QuestionID
	}
	qs, err := getQuestions(ctx, s.pool, ids)
	if err != nil {
		return nil, err
	}
	for _, it := range set {
		p.Items = append(p.Items, PreviewItem{Order: it.Order, Question: qs[it.QuestionID]})
	}
	return p, nil
}
