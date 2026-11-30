package question

import (
	"context"
	"time"
)

// Starting values to tune with real data.
const (
	// CalibrateAfter is how many first answers a question needs before its real difficulty overrides
	// the editor's guess. Editors' guesses are often wrong, especially across Amharic and English audiences.
	CalibrateAfter = 200
	EasyAbove      = 0.75 // first-try correct rate above this is easy
	HardBelow      = 0.40 // below this is hard; in between is medium

	// A question is worth a look when almost everyone, or almost no one, gets it right.
	TooEasyAbove   = 0.95
	TooHardBelow   = 0.10
	ReportsToFlag  = 3
	SkipRateToFlag = 0.30
	SkipSampleMin  = 50 // shown at least this often before the skip rate means anything
	ExpiringInDays = 7
)

// LevelForRate is the level a question's first-try correct rate says it is. ok is false until there are
// enough answers to say.
func LevelForRate(firstCorrect, firstAnswered int) (level string, ok bool) {
	if firstAnswered < CalibrateAfter {
		return "", false
	}
	rate := float64(firstCorrect) / float64(firstAnswered)
	switch {
	case rate > EasyAbove:
		return "easy", true
	case rate < HardBelow:
		return "hard", true
	}
	return "medium", true
}

// Recalibrate sets each question's measured level from how players really do on it. Only a player's
// first answer counts, since a repeat is inflated by memory. Questions an editor locked keep their
// level. It returns how many questions changed level.
func (s *Service) Recalibrate(ctx context.Context) (int, error) {
	tag, err := s.pool.Exec(ctx, `UPDATE questions q SET measured_level = m.level
		FROM (SELECT question_id, CASE
				WHEN first_correct::float / first_answered > $2 THEN 'easy'
				WHEN first_correct::float / first_answered < $3 THEN 'hard'
				ELSE 'medium' END AS level
			FROM question_stats WHERE first_answered >= $1) m
		WHERE m.question_id = q.id AND NOT q.level_locked AND q.measured_level IS DISTINCT FROM m.level`,
		CalibrateAfter, EasyAbove, HardBelow)
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}

// AttentionItem is a question an editor should look at, and why.
type AttentionItem struct {
	ID       string     `json:"id"`
	Reason   string     `json:"reason"` // too_easy | too_hard | reported | skipped | expiring
	Detail   string     `json:"detail"`
	Category string     `json:"category"`
	Level    string     `json:"level"`
	Text     string     `json:"text"` // English
	Status   string     `json:"status"`
	Expires  *time.Time `json:"expiresAt,omitempty"`
}

// Attention lists published questions that should be fixed or retired: almost everyone or almost
// no one gets them right, players report them or skip them, or they are about to expire.
func (s *Service) Attention(ctx context.Context) ([]AttentionItem, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, reason, detail, category_id, level, en, status, expires_at FROM (
			SELECT q.id, 'too_easy' AS reason, round(100.0 * st.first_correct / st.first_answered) || '% get it right first time' AS detail,
				q.category_id, q.difficulty AS level, q.text->>'en' AS en, q.status, q.expires_at, 1 AS rank
			FROM questions q JOIN question_stats st ON st.question_id = q.id
			WHERE q.status = 'published' AND st.first_answered >= $1 AND st.first_correct::float / st.first_answered > $2
			UNION ALL
			SELECT q.id, 'too_hard', round(100.0 * st.first_correct / st.first_answered) || '% get it right first time',
				q.category_id, q.difficulty, q.text->>'en', q.status, q.expires_at, 1
			FROM questions q JOIN question_stats st ON st.question_id = q.id
			WHERE q.status = 'published' AND st.first_answered >= $1 AND st.first_correct::float / st.first_answered < $3
			UNION ALL
			SELECT q.id, 'reported', count(*) || ' open reports', q.category_id, q.difficulty, q.text->>'en', q.status, q.expires_at, 0
			FROM questions q JOIN question_reports r ON r.question_id = q.id AND r.status = 'open'
			WHERE q.status = 'published' GROUP BY q.id HAVING count(*) >= $4
			UNION ALL
			SELECT q.id, 'skipped', round(100.0 * st.skips / st.shown) || '% of players skip it', q.category_id, q.difficulty,
				q.text->>'en', q.status, q.expires_at, 2
			FROM questions q JOIN question_stats st ON st.question_id = q.id
			WHERE q.status = 'published' AND st.shown >= $5 AND st.skips::float / st.shown > $6
			UNION ALL
			SELECT q.id, 'expiring', 'expires ' || to_char(q.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), q.category_id, q.difficulty,
				q.text->>'en', q.status, q.expires_at, 3
			FROM questions q
			WHERE q.status = 'published' AND q.expires_at IS NOT NULL AND q.expires_at BETWEEN $7 AND $7 + make_interval(days => $8)
		) x ORDER BY rank, id LIMIT 200`,
		CalibrateAfter, TooEasyAbove, TooHardBelow, ReportsToFlag, SkipSampleMin, SkipRateToFlag, s.now(), ExpiringInDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AttentionItem{}
	for rows.Next() {
		var a AttentionItem
		if err := rows.Scan(&a.ID, &a.Reason, &a.Detail, &a.Category, &a.Level, &a.Text, &a.Status, &a.Expires); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
