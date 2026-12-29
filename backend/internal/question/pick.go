package question

import (
	"context"

	"laynot/backend/internal/client"
	"laynot/backend/internal/httpx"
)

// PickIDs draws n random question ids for a game that must not leak the Daily Challenge (a duel). It
// uses the same pool as practice and Topic Play: published, not expired, and nothing reserved for the
// Daily or scheduled for today or later. category is "" or "mixed" for any category; level is "mixed" or
// the effective level. It returns fewer than n only when the pool is too small, and the caller decides
// what that means. An older app only gets questions it was built with.
func (s *Service) PickIDs(ctx context.Context, category, level string, n int) ([]string, error) {
	if category == "mixed" {
		category = ""
	}
	if category != "" {
		exists, open, err := categoryOpen(ctx, s.pool, category)
		switch {
		case err != nil:
			return nil, err
		case !exists:
			return nil, httpx.BadRequest("category_invalid", "unknown category")
		case !open:
			return nil, httpx.Conflict("category_unavailable", "this category isn't available right now")
		}
	}
	if level == "" {
		level = "mixed"
	}
	if level != "mixed" && !contains(Difficulties, level) {
		return nil, httpx.BadRequest("level_invalid", "level must be easy, medium, hard or mixed")
	}
	rows, err := s.pool.Query(ctx, `SELECT q.id FROM questions q
		WHERE `+ServableSQL("$1", "$2", "$3")+client.OwnBank(ctx)+`
		  AND ($4 = '' OR q.category_id = $4) AND ($5 = 'mixed' OR `+LevelSQL+` = $5)
		ORDER BY random() LIMIT $6`, s.now(), s.Today(), ReleaseDays, category, level, n)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// Contents is the full questions with these ids, in the same order. One that no longer exists is left out.
func (s *Service) Contents(ctx context.Context, ids []string) ([]PlayQuestion, error) {
	byID, err := getQuestions(ctx, s.pool, ids)
	if err != nil {
		return nil, err
	}
	out := make([]PlayQuestion, 0, len(ids))
	for _, id := range ids {
		if q := byID[id]; q != nil {
			p := q.Play()
			p.Category = client.Category(ctx, p.Category)
			out = append(out, p)
		}
	}
	return out, nil
}
