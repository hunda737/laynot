package question

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// Starting values to tune with real data.
const (
	// QuestionTime is generous because Amharic text runs longer than English.
	QuestionTime = 20 * time.Second
	// AnswerGrace covers network delay: an answer this much past the limit still counts.
	AnswerGrace = 3 * time.Second
	// ClientTolerance is how far the phone's own timing may differ from the server's. The phone
	// measures from when it showed the question, so it is never longer than the server's figure; an
	// answer claiming much less than the server saw is held up to server time minus this.
	ClientTolerance = 3 * time.Second
	// MinScoredTime stops a bot earning the full speed bonus by answering instantly.
	MinScoredTime = time.Second
	// SpeedBonusShare is the most a fast answer adds, as a share of the question's base points.
	SpeedBonusShare = 0.5

	// LaunchDay is the first Daily Challenge; the share card's number counts from it (clock.ts).
	LaunchDay = "2026-11-01"
)

// BasePoints is what a correct answer is worth by level. Speed is a bonus, not the main score, so
// accuracy decides the ranking: a perfect set is 270.
var BasePoints = map[string]int{"easy": 10, "medium": 20, "hard": 30}

// ScoreAnswer is the base points for the level plus a speed bonus of up to half of them, shrinking
// as the time runs down. A wrong answer or a timeout scores nothing.
func ScoreAnswer(level string, correct bool, elapsed, limit time.Duration) int {
	if !correct {
		return 0
	}
	base, ok := BasePoints[level]
	if !ok {
		base = BasePoints["medium"]
	}
	elapsed = max(elapsed, MinScoredTime)
	remaining := min(max(limit-elapsed, 0), limit)
	return base + int(math.Round(float64(base)*SpeedBonusShare*float64(remaining)/float64(limit)))
}

// scoredElapsed is the time to score: the phone's figure, kept between the server's figure minus
// ClientTolerance and the server's figure. Without the phone's figure it is the server's.
func scoredElapsed(server time.Duration, client *time.Duration) time.Duration {
	if client == nil {
		return server
	}
	return min(max(*client, max(server-ClientTolerance, 0)), server)
}

// Today is the Daily Challenge day: the calendar day in DAILY_TZ (EAT), which resets at local midnight.
func (s *Service) Today() string { return s.now().In(s.tz).Format(time.DateOnly) }

func DailyNumber(day string) int {
	a, _ := time.Parse(time.DateOnly, LaunchDay)
	b, _ := time.Parse(time.DateOnly, day)
	return int(b.Sub(a).Hours()/24) + 1
}

// DailyItem is one question of a day's set. The order of its choices is not stored: every player gets
// their own, derived from the day, their id and the question's place (see choiceOrder).
type DailyItem struct {
	QuestionID string `json:"questionId"`
}

// choiceOrder is the shuffle of one player's choices for one daily question. It differs between
// players, so "the answer is C" can't be passed around a chat group.
func choiceOrder(day string, userID int64, idx int) [4]int {
	return Permutation(fmt.Sprintf("daily:%s:%d:%d", day, userID, idx))
}

// errUnavailable is what players get for a day whose set an editor hasn't filled in and approved.
// Nothing fills it in for them: a day is only ever what an editor chose and reviewed.
var errUnavailable = httpx.Conflict("daily_unavailable", "today's Daily Challenge isn't ready yet")

func isUnavailable(err error) bool {
	var apiErr *httpx.Error
	return errors.As(err, &apiErr) && apiErr.Code == errUnavailable.Code
}

// dailySet returns the day's questions, but only an approved day's. Serving today's set marks its
// questions as used today.
func (s *Service) dailySet(ctx context.Context, day string) ([]DailyItem, error) {
	row, err := loadSetRow(ctx, s.pool, day)
	if err != nil {
		return nil, err
	}
	if row == nil || row.status != "approved" {
		return nil, errUnavailable
	}
	items, err := storedSet(ctx, s.pool, day)
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, errUnavailable
	}
	if day == s.Today() {
		if err := s.markServed(ctx, day, items); err != nil {
			return nil, err
		}
	}
	return items, nil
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

// markServed records that today's questions have been used, so the next set avoids them for a while
// and category play holds them back. It runs once per process per day; the update is idempotent.
func (s *Service) markServed(ctx context.Context, day string, items []DailyItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.marked == day {
		return nil
	}
	ids := make([]string, len(items))
	for i, it := range items {
		ids[i] = it.QuestionID
	}
	if _, err := s.pool.Exec(ctx, `UPDATE questions SET last_daily_day = $1::text::date
		WHERE id = ANY($2) AND (last_daily_day IS NULL OR last_daily_day < $1::text::date)`, day, ids); err != nil {
		return err
	}
	s.marked = day
	return nil
}

// --- Player flow -----------------------------------------------------------------------------

// ServedQuestion is what a player sees: the text and the choices in their own order, never the answer.
type ServedQuestion struct {
	Idx         int          `json:"idx"`
	Total       int          `json:"total"`
	QuestionID  string       `json:"questionId"`
	Category    string       `json:"category"`
	Difficulty  string       `json:"difficulty"` // the level it is scored at
	Text        Localized    `json:"text"`
	Choices     [4]Localized `json:"choices"`
	Picture     string       `json:"picture,omitempty"`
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
	Status      string          `json:"status"` // unavailable | not_started | in_progress | finished
	Score       int             `json:"score"`
	Correct     int             `json:"correct"`
	Answers     []AnswerMark    `json:"answers"`
	Current     *ServedQuestion `json:"current"` // the question waiting for an answer, if any
	Streak      Streak          `json:"streak"`
}

type attemptRow struct {
	ID       int64
	UserID   int64
	Day      string
	Score    int
	Correct  int
	Finished bool
}

func lockAttempt(ctx context.Context, tx pgx.Tx, userID int64, day string) (*attemptRow, error) {
	var a attemptRow
	err := tx.QueryRow(ctx, `SELECT id, user_id, day::text, score, correct, finished_at IS NOT NULL FROM daily_attempts
		WHERE user_id = $1 AND day = $2::text::date FOR UPDATE`, userID, day).
		Scan(&a.ID, &a.UserID, &a.Day, &a.Score, &a.Correct, &a.Finished)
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
	Level      string
}

func answerRows(ctx context.Context, q db.Querier, attemptID int64) ([]answerRow, error) {
	rows, err := q.Query(ctx, `SELECT idx, question_id, served_at, answered_at IS NOT NULL, mark, points, coalesce(level, '')
		FROM daily_answers WHERE attempt_id = $1 ORDER BY idx`, attemptID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[answerRow])
}

func (s *Service) State(ctx context.Context, userID int64) (*DailyState, error) {
	day := s.Today()
	streak, err := s.streak(ctx, s.pool, userID)
	if err != nil {
		return nil, err
	}
	set, err := s.dailySet(ctx, day)
	if isUnavailable(err) {
		return &DailyState{Day: day, Number: DailyNumber(day), TimeLimitMs: int(s.limit.Milliseconds()),
			Status: "unavailable", Answers: []AnswerMark{}, Streak: streak}, nil
	}
	if err != nil {
		return nil, err
	}
	st := &DailyState{Day: day, Number: DailyNumber(day), Total: len(set), TimeLimitMs: int(s.limit.Milliseconds()),
		Status: "not_started", Answers: []AnswerMark{}, Streak: streak}
	var a attemptRow
	err = s.pool.QueryRow(ctx, `SELECT id, user_id, day::text, score, correct, finished_at IS NOT NULL FROM daily_attempts
		WHERE user_id = $1 AND day = $2::text::date`, userID, day).Scan(&a.ID, &a.UserID, &a.Day, &a.Score, &a.Correct, &a.Finished)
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
			st.Current, err = s.serve(ctx, s.pool, userID, day, set, r.Idx, r.ServedAt)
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
	TotalMs int          `json:"totalMs"`
	Answers []AnswerMark `json:"answers"`
	Streak  Streak       `json:"streak"`
}

// Next serves the next question and starts its clock. If the current one is still waiting for an
// answer it is served again with its clock still running; if its time ran out it counts as a timeout.
func (s *Service) Next(ctx context.Context, userID int64) (*NextResult, error) {
	day := s.Today()
	set, err := s.dailySet(ctx, day)
	if err != nil {
		return nil, err
	}
	// Refused before the first question, so an older app can't get stuck halfway through the day.
	if err := s.needsPictures(ctx, set); err != nil {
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
				q, err := s.serve(ctx, tx, userID, day, set, last.Idx, last.ServedAt)
				res = &NextResult{Question: q}
				return err
			}
			if err := s.recordTimeout(ctx, tx, userID, a.ID, last); err != nil {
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
		x, err := getQuestion(ctx, tx, set[next].QuestionID, false)
		if err != nil {
			return fmt.Errorf("daily question %s: %w", set[next].QuestionID, err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO daily_answers (attempt_id, idx, question_id, served_at, level)
			VALUES ($1, $2, $3, $4, $5)`, a.ID, next, x.ID, servedAt, x.EffectiveLevel()); err != nil {
			return err
		}
		q, err := s.serve(ctx, tx, userID, day, set, next, servedAt)
		res = &NextResult{Question: q}
		return err
	})
	return res, err
}

// needsPictures refuses an older app a set with a picture question in it. Everyone plays the same set, so
// nothing is swapped for another question.
func (s *Service) needsPictures(ctx context.Context, set []DailyItem) error {
	if client.Current(ctx) {
		return nil
	}
	ids := make([]string, len(set))
	for i, it := range set {
		ids[i] = it.QuestionID
	}
	var pictured bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM questions WHERE id = ANY($1) AND picture <> '')`, ids).Scan(&pictured)
	if err == nil && pictured {
		return client.ErrUpdate()
	}
	return err
}

func (s *Service) serve(ctx context.Context, q db.Querier, userID int64, day string, set []DailyItem, idx int, servedAt time.Time) (*ServedQuestion, error) {
	item := set[idx]
	x, err := getQuestion(ctx, q, item.QuestionID, false)
	if err != nil {
		return nil, fmt.Errorf("daily question %s: %w", item.QuestionID, err)
	}
	if x.Picture != "" && !client.Current(ctx) {
		return nil, client.ErrUpdate()
	}
	sq := &ServedQuestion{
		Idx: idx, Total: len(set), QuestionID: x.ID, Category: client.Category(ctx, x.Category), Difficulty: x.EffectiveLevel(), Text: x.Text, Picture: x.Picture,
		ServedAt: servedAt, TimeLimitMs: int(s.limit.Milliseconds()),
		RemainingMs: int(max(s.limit-s.now().Sub(servedAt), 0).Milliseconds()),
	}
	for k, o := range choiceOrder(day, userID, idx) {
		sq.Choices[k] = x.Choices[o]
	}
	return sq, nil
}

func (s *Service) recordTimeout(ctx context.Context, tx pgx.Tx, userID, attemptID int64, r answerRow) error {
	if _, err := tx.Exec(ctx, `UPDATE daily_answers SET answered_at = $3, mark = 'timeout', points = 0, elapsed_ms = $4,
		server_ms = $4 WHERE attempt_id = $1 AND idx = $2`, attemptID, r.Idx, r.ServedAt.Add(s.limit), s.limit.Milliseconds()); err != nil {
		return err
	}
	return RecordSeen(ctx, tx, userID, r.QuestionID, false, s.now(), "daily", s.limit)
}

type AnswerResult struct {
	Idx         int       `json:"idx"`
	Mark        string    `json:"mark"`
	Pick        *int      `json:"pick"`
	CorrectPick int       `json:"correctPick"`
	Points      int       `json:"points"`
	ElapsedMs   int64     `json:"elapsedMs"` // the time that was scored
	Fact        Localized `json:"fact"`
	Score       int       `json:"score"`
	Correct     int       `json:"correct"`
	Finished    bool      `json:"finished"`
	Summary     *Summary  `json:"summary"`
}

// Answer scores the player's pick (a display position, or nil for "time ran out") against the
// server's clock. The phone may also report how long it took (clientMs); that is only used to be fair to
// slow connections, within ClientTolerance of what the server measured. It finds the waiting
// question in today's attempt or, just after midnight, yesterday's.
func (s *Service) Answer(ctx context.Context, userID int64, idx int, pick *int, clientMs *int) (*AnswerResult, error) {
	if pick != nil && (*pick < 0 || *pick > 3) {
		return nil, httpx.BadRequest("pick_invalid", "pick must be 0 to 3 or null")
	}
	var client *time.Duration
	if clientMs != nil {
		if *clientMs < 0 {
			return nil, httpx.BadRequest("client_ms_invalid", "clientMs can't be negative")
		}
		d := time.Duration(*clientMs) * time.Millisecond
		client = &d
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
		x, err := getQuestion(ctx, tx, set[idx].QuestionID, false)
		if err != nil {
			return err
		}
		order := choiceOrder(a.Day, userID, idx)

		now := s.now()
		server := min(now.Sub(r.ServedAt), time.Hour)
		scored := min(scoredElapsed(server, client), s.limit)
		mark, points, correct := "timeout", 0, false
		if pick != nil && server <= s.limit+s.grace {
			correct = order[*pick] == 0
			mark = "wrong"
			if correct {
				mark = "correct"
			}
			points = ScoreAnswer(r.Level, correct, scored, s.limit)
		} else {
			scored = s.limit
		}
		if _, err := tx.Exec(ctx, `UPDATE daily_answers SET answered_at = $3, pick = $4, mark = $5, points = $6,
			elapsed_ms = $7, server_ms = $8, client_ms = $9 WHERE attempt_id = $1 AND idx = $2`,
			a.ID, idx, now, pick, mark, points, scored.Milliseconds(), server.Milliseconds(), clientMs); err != nil {
			return err
		}
		correctN := 0
		if correct {
			correctN = 1
		}
		if _, err := tx.Exec(ctx, `UPDATE daily_attempts SET score = score + $2, correct = correct + $3 WHERE id = $1`,
			a.ID, points, correctN); err != nil {
			return err
		}
		// A daily question counts as seen, so category play never serves it to this player.
		if err := RecordSeen(ctx, tx, userID, x.ID, correct, now, "daily", scored); err != nil {
			return err
		}

		res = &AnswerResult{Idx: idx, Mark: mark, Pick: pick, Points: points, ElapsedMs: scored.Milliseconds(),
			Fact: x.Fact, Score: a.Score + points, Correct: a.Correct + correctN}
		for k, o := range order {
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

// RecordSeen notes that a player has answered a question. It joins their seen list, so category play
// won't serve it again, and it counts towards the question's stats. A player's first answer to a
// question is counted separately: that is the honest signal of how hard it is.
func RecordSeen(ctx context.Context, q db.Querier, userID int64, questionID string, correct bool, now time.Time,
	source string, elapsed time.Duration) error {
	var first bool
	if err := q.QueryRow(ctx, `INSERT INTO player_seen (user_id, seen_key, question_id, first_seen_at, last_seen_at, last_correct, source)
		SELECT $1, coalesce(group_id, id), id, $3, $3, $4, $5 FROM questions WHERE id = $2
		ON CONFLICT (user_id, seen_key) DO UPDATE SET last_seen_at = $3, times = player_seen.times + 1,
			last_correct = $4, question_id = $2
		RETURNING (xmax = 0)`, userID, questionID, now, correct, source).Scan(&first); err != nil {
		return err
	}
	n := func(b bool) int {
		if b {
			return 1
		}
		return 0
	}
	_, err := q.Exec(ctx, `INSERT INTO question_stats (question_id, shown, answered, correct, first_answered, first_correct, total_ms, updated_at)
		VALUES ($1, 1, 1, $2, $3, $4, $5, $6)
		ON CONFLICT (question_id) DO UPDATE SET shown = question_stats.shown + 1, answered = question_stats.answered + 1,
			correct = question_stats.correct + $2, first_answered = question_stats.first_answered + $3,
			first_correct = question_stats.first_correct + $4, total_ms = question_stats.total_ms + $5, updated_at = $6`,
		questionID, n(correct), n(first), n(first && correct), elapsed.Milliseconds(), now)
	return err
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

// finish closes an attempt: it totals the time for tie-breaks and flags it if it looks automated.
// The flag uses the server's own measurement, which the phone can't shorten.
func (s *Service) finish(ctx context.Context, tx pgx.Tx, attemptID int64) error {
	rows, err := tx.Query(ctx, `SELECT mark, COALESCE(server_ms, elapsed_ms, 0) FROM daily_answers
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
	_, err = tx.Exec(ctx, `UPDATE daily_attempts SET finished_at = $2, flagged = $3, flag_reason = $4,
		total_ms = (SELECT COALESCE(sum(elapsed_ms), 0) FROM daily_answers WHERE attempt_id = $1)
		WHERE id = $1`, attemptID, s.now(), reason != "", reason)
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
	if err := q.QueryRow(ctx, `SELECT total_ms FROM daily_attempts WHERE id = $1`, a.ID).Scan(&sum.TotalMs); err != nil {
		return nil, err
	}
	for _, r := range rows {
		if r.Answered {
			sum.Answers = append(sum.Answers, AnswerMark{Idx: r.Idx, Mark: *r.Mark, Points: r.Points})
		}
	}
	if sum.Streak, err = s.streak(ctx, q, a.UserID); err != nil {
		return nil, err
	}
	return sum, nil
}
