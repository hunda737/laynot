package question

import (
	"context"

	"laynot/backend/internal/client"
	"laynot/backend/internal/httpx"
)

// notInOlderBundle leaves out of a duel what an older app can't show. A duel sends ids only, and the app looks
// them up in the questions it was built with: the new Capital Cities ids ("cap-…") aren't among them.
func notInOlderBundle(ctx context.Context) string {
	if client.Current(ctx) {
		return ""
	}
	return client.NoPictures(ctx) + ` AND q.id NOT LIKE 'cap-%'`
}

// PickIDs draws n random question ids for a game that must not leak the Daily Challenge (a duel). It
// uses the same pool as practice and Topic Play: published, not expired, and nothing reserved for the
// Daily or scheduled for today or later. category is "" or "mixed" for any category; level is "mixed" or
// the effective level. It returns fewer than n only when the pool is too small, and the caller decides
// what that means.
func (s *Service) PickIDs(ctx context.Context, category, level string, n int) ([]string, error) {
	if category == "mixed" {
		category = ""
	}
	if category != "" {
		var ok bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, category).Scan(&ok); err != nil {
			return nil, err
		}
		if !ok {
			return nil, httpx.BadRequest("category_invalid", "unknown category")
		}
	}
	if level == "" {
		level = "mixed"
	}
	if level != "mixed" && !contains(Difficulties, level) {
		return nil, httpx.BadRequest("level_invalid", "level must be easy, medium, hard or mixed")
	}
	rows, err := s.pool.Query(ctx, `SELECT q.id FROM questions q
		WHERE `+ServableSQL("$1", "$2", "$3")+notInOlderBundle(ctx)+`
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
