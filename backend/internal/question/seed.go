package question

import (
	"context"
	"encoding/json"
	"fmt"
	"os"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type SeedCategory struct {
	ID        string    `json:"id"`
	Icon      string    `json:"icon"`
	Color     string    `json:"color"`
	SortOrder int       `json:"sortOrder"`
	Name      Localized `json:"name"`
}

type SeedQuestion struct {
	ID         string       `json:"id"`
	Category   string       `json:"category"`
	Difficulty string       `json:"difficulty"`
	Text       Localized    `json:"text"`
	Choices    [4]Localized `json:"choices"`
	Fact       Localized    `json:"fact"`
	Daily      bool         `json:"daily"`
	Picture    string       `json:"picture"`
}

type SeedResult struct {
	Categories, Inserted, Updated, Skipped int
}

// Seed loads the bank exported by app/scripts/export-questions.mjs. Categories are only added:
// one that exists keeps the name, look and place staff gave it.
// Questions are inserted as published in file order; ones that already exist are skipped unless
// overwrite is set, in which case their content is replaced (status and history are kept).
func Seed(ctx context.Context, pool *pgxpool.Pool, path string, overwrite bool) (SeedResult, error) {
	var res SeedResult
	b, err := os.ReadFile(path)
	if err != nil {
		return res, err
	}
	var file struct {
		Categories []SeedCategory `json:"categories"`
		Questions  []SeedQuestion `json:"questions"`
	}
	if err := json.Unmarshal(b, &file); err != nil {
		return res, fmt.Errorf("parse %s: %w", path, err)
	}
	for _, q := range file.Questions {
		c := Content{Category: q.Category, Difficulty: q.Difficulty, Text: q.Text, Choices: q.Choices, Fact: q.Fact, Picture: q.Picture}
		c.Normalize()
		if err := c.Validate(); err != nil {
			return res, fmt.Errorf("question %s: %w", q.ID, err)
		}
	}

	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		for _, c := range file.Categories {
			name, _ := json.Marshal(c.Name)
			if _, err := tx.Exec(ctx, `INSERT INTO categories (id, sort_order, icon, color, name, shown_at)
				VALUES ($1, CASE WHEN EXISTS (SELECT 1 FROM categories WHERE sort_order = $2)
					THEN (SELECT max(sort_order) + 1 FROM categories) ELSE $2 END, $3, coalesce(NULLIF($4, ''), 'slate'), $5, now())
				ON CONFLICT (id) DO NOTHING`, c.ID, c.SortOrder, c.Icon, c.Color, name); err != nil {
				return fmt.Errorf("category %s: %w", c.ID, err)
			}
			res.Categories++
		}

		// New questions go after everything already in the table, in file order.
		var nextOrd int
		if err := tx.QueryRow(ctx, `SELECT COALESCE(max(ord), -1) + 1 FROM questions`).Scan(&nextOrd); err != nil {
			return err
		}
		for _, q := range file.Questions {
			text, _ := json.Marshal(q.Text)
			choices, _ := json.Marshal(q.Choices)
			fact, _ := json.Marshal(q.Fact)
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM questions WHERE id = $1)`, q.ID).Scan(&exists); err != nil {
				return err
			}
			switch {
			case exists && !overwrite:
				res.Skipped++
			case exists:
				if _, err := tx.Exec(ctx, `UPDATE questions SET category_id = $2, difficulty = $3, text = $4,
					choices = $5, fact = $6, daily_eligible = $7, picture = $8, version = version + 1, updated_at = now()
					WHERE id = $1`, q.ID, q.Category, q.Difficulty, text, choices, fact, q.Daily, q.Picture); err != nil {
					return fmt.Errorf("question %s: %w", q.ID, err)
				}
				res.Updated++
			default:
				if _, err := tx.Exec(ctx, `INSERT INTO questions
					(id, category_id, difficulty, text, choices, fact, daily_eligible, status, ord, published_at, picture)
					VALUES ($1, $2, $3, $4, $5, $6, $7, 'published', $8, now(), $9)`,
					q.ID, q.Category, q.Difficulty, text, choices, fact, q.Daily, nextOrd, q.Picture); err != nil {
					return fmt.Errorf("question %s: %w", q.ID, err)
				}
				nextOrd++
				res.Inserted++
			}
		}
		return nil
	})
	return res, err
}
