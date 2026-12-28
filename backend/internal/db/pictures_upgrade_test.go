package db_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"laynot/backend/internal/db"
	"laynot/backend/internal/question"
	"laynot/backend/internal/testutil"
)

// A release only runs migrations. 0016 and 0017 have to bring a database that already has its bank and players to the same
// questions a fresh install gets from the seed, without losing anything.
func TestPicturesMigrationUpgradesAnExistingBank(t *testing.T) {
	ctx := context.Background()
	pool := testutil.EmptyPool(t)
	root := testutil.ModuleRoot(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	one := func(sql string, args ...any) (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// The schema as it was, up to 0015.
	exec(`CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
	files, err := filepath.Glob(filepath.Join(root, "internal", "db", "migrations", "*.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		name := filepath.Base(f[:len(f)-len(".sql")])
		if name >= "0016" {
			continue
		}
		sql, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(sql))
		exec(`INSERT INTO schema_migrations (version) VALUES ($1)`, name)
	}

	// The bank as it was: the seed without the two new categories, the moved questions still in Geography.
	b, err := os.ReadFile(filepath.Join(root, "seed", "questions.json"))
	if err != nil {
		t.Fatal(err)
	}
	var seed struct {
		Categories []question.SeedCategory `json:"categories"`
		Questions  []question.SeedQuestion `json:"questions"`
	}
	if err := json.Unmarshal(b, &seed); err != nil {
		t.Fatal(err)
	}
	for _, c := range seed.Categories {
		if c.ID == "flags" || c.ID == "capitals" {
			continue
		}
		exec(`INSERT INTO categories (id, sort_order, icon, name) VALUES ($1, $2, $3, $4)`, c.ID, c.SortOrder, c.Icon, c.Name)
	}
	ord := 0
	for _, q := range seed.Questions {
		category := q.Category
		if category == "capitals" && q.ID[:4] == "geo-" {
			category = "geography"
		} else if category == "capitals" || category == "flags" {
			continue
		}
		exec(`INSERT INTO questions (id, category_id, difficulty, text, choices, fact, daily_eligible, status, ord)
			VALUES ($1, $2, $3, $4, $5, $6, $7, 'published', $8)`, q.ID, category, q.Difficulty, q.Text, q.Choices, q.Fact, q.Daily, ord)
		ord++
	}
	// An editor retired one of the moving questions and had written two of the new ones; a player has history.
	exec(`UPDATE questions SET status = 'retired' WHERE id = 'geo-13'`)
	exec(`UPDATE questions SET text = '{"en":"What is the capital of Uganda?","am":"x"}' WHERE id = 'gen-01'`)
	exec(`UPDATE questions SET text = '{"en":"what is the capital of Albania?","am":"x"}' WHERE id = 'gen-02'`)
	exec(`INSERT INTO users (display_name) VALUES ('old player')`)
	exec(`INSERT INTO player_category (user_id, category_id) SELECT id, 'geography' FROM users`)
	exec(`INSERT INTO player_seen (user_id, seen_key, question_id, source, last_seen_at, last_correct) SELECT id, 'geo-03', 'geo-03', 'topic', now(), true FROM users`)
	exec(`INSERT INTO daily_sets (day, items) VALUES ('2026-11-20', '[{"questionId":"geo-03"}]')`)
	before := one(`SELECT count(*) FROM questions`)

	ran, err := db.Migrate(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if len(ran) != 2 || ran[0] != "0016_pictures" || ran[1] != "0017_more_flags_capitals" {
		t.Fatalf("applied %v", ran)
	}

	for sql, want := range map[string]int{
		`SELECT count(*) FROM categories`: 10,
		`SELECT count(*) FROM questions`:  before + 100 + 77 + 50 + 49, // two new capitals were already there
		`SELECT count(*) FROM questions WHERE category_id = 'flags' AND picture <> '' AND status = 'published'`:  100,
		`SELECT count(*) FROM questions WHERE category_id = 'flags' AND picture <> '' AND status = 'in_review'`:  50,
		`SELECT count(*) FROM questions WHERE status = 'in_review' AND published_at IS NULL`:                     99,
		`SELECT count(*) FROM questions WHERE category_id = 'capitals'`:                                          148,
		`SELECT count(*) FROM questions WHERE category_id = 'geography'`:                                         78,
		`SELECT count(*) FROM questions WHERE id = 'geo-13' AND status = 'retired' AND category_id = 'capitals'`: 1,
		`SELECT count(*) FROM questions WHERE id = 'geo-03' AND category_id = 'capitals' AND version = 2`:        1,
		`SELECT count(*) FROM player_category WHERE category_id = 'geography'`:                                   1,
		`SELECT count(*) FROM player_seen WHERE seen_key = 'geo-03'`:                                             1,
		`SELECT count(*) FROM daily_sets`:                                                                        1,
		`SELECT count(*) - count(DISTINCT ord) FROM questions`:                                                   0,
	} {
		if got := one(sql); got != want {
			t.Errorf("%s = %d, want %d", sql, got, want)
		}
	}

	// The migration's rows are the seed's rows: seeding afterwards adds only the two that were skipped.
	res, err := question.Seed(ctx, pool, filepath.Join(root, "seed", "questions.json"), false)
	if err != nil {
		t.Fatal(err)
	}
	if res.Inserted != 2 {
		t.Errorf("seed inserted %d", res.Inserted)
	}
	for _, q := range seed.Questions {
		if q.Category != "flags" && q.Category != "capitals" {
			continue
		}
		if q.ID[:4] != "geo-" && one(`SELECT count(*) FROM questions WHERE id = $1 AND text = $2 AND choices = $3 AND fact = $4
			AND picture = $5 AND difficulty = $6 AND daily_eligible = $7`, q.ID, q.Text, q.Choices, q.Fact, q.Picture, q.Difficulty, q.Daily) != 1 {
			t.Errorf("%s differs from the seed", q.ID)
		}
	}
}
