package db_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"laynot/backend/internal/db"
	"laynot/backend/internal/testutil"
)

// Every other test migrates a fresh schema. This one builds the database as it was before the game
// engine (migrations 0001 to 0003, with real rows in it) and checks that 0004 upgrades it in place.
func TestGameMigrationUpgradesAnExistingDatabase(t *testing.T) {
	ctx := context.Background()
	pool := testutil.EmptyPool(t)
	dir := filepath.Join(testutil.ModuleRoot(t), "internal", "db", "migrations")

	if _, err := pool.Exec(ctx, `CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"0001_users", "0002_questions", "0003_daily"} {
		sql, err := os.ReadFile(filepath.Join(dir, name+".sql"))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO schema_migrations (version) VALUES ($1)`, name); err != nil {
			t.Fatal(err)
		}
	}

	// A bank, a daily set that was already played (in the old format, with a choice order), and an attempt.
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO categories (id, sort_order, icon, name) VALUES ('science', 0, '', '{"en":"Science","am":"ሳይንስ"}')`)
	for i, id := range []string{"sci-1", "sci-2", "sci-3"} {
		exec(`INSERT INTO questions (id, category_id, difficulty, text, choices, fact, daily_eligible, status, ord)
			VALUES ($1, 'science', 'easy', '{"en":"q","am":"q"}',
				'[{"en":"a","am":"a"},{"en":"b","am":"b"},{"en":"c","am":"c"},{"en":"d","am":"d"}]',
				'{"en":"f","am":"f"}', true, 'published', $2)`, id, i)
	}
	exec(`INSERT INTO daily_sets (day, items) VALUES ('2026-11-20',
		'[{"questionId":"sci-1","order":[2,0,3,1]},{"questionId":"sci-2","order":[0,1,2,3]}]')`)
	exec(`INSERT INTO users (display_name) VALUES ('old player')`)
	exec(`INSERT INTO daily_attempts (user_id, day, finished_at, score, correct)
		SELECT id, '2026-11-20', now(), 250, 2 FROM users`)

	ran, err := db.Migrate(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if len(ran) < 1 || ran[0] != "0004_game" {
		t.Fatalf("applied %v, want 0004_game first", ran)
	}
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Fatalf("a second run applied %v (err %v)", again, err)
	}

	// The day that was already played counts as approved, and its questions remember when they were used.
	var status string
	if err := pool.QueryRow(ctx, `SELECT status FROM daily_sets WHERE day = '2026-11-20'`).Scan(&status); err != nil || status != "approved" {
		t.Fatalf("old daily set status %q (err %v)", status, err)
	}
	for id, want := range map[string]string{"sci-1": "2026-11-20", "sci-2": "2026-11-20", "sci-3": ""} {
		var got *string
		if err := pool.QueryRow(ctx, `SELECT last_daily_day::text FROM questions WHERE id = $1`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if (want == "" && got != nil) || (want != "" && (got == nil || *got != want)) {
			t.Errorf("%s last_daily_day = %v, want %q", id, got, want)
		}
	}

	// Existing rows pick up the defaults, and the old set's items are still there.
	var tags []string
	var locked bool
	var items int
	if err := pool.QueryRow(ctx, `SELECT tags, level_locked FROM questions WHERE id = 'sci-3'`).Scan(&tags, &locked); err != nil || len(tags) != 0 || locked {
		t.Fatalf("defaults: %v %v (err %v)", tags, locked, err)
	}
	if err := pool.QueryRow(ctx, `SELECT jsonb_array_length(items) FROM daily_sets WHERE day = '2026-11-20'`).Scan(&items); err != nil || items != 2 {
		t.Fatalf("items: %d (err %v)", items, err)
	}
	var total int
	if err := pool.QueryRow(ctx, `SELECT total_ms FROM daily_attempts`).Scan(&total); err != nil || total != 0 {
		t.Fatalf("old attempt total_ms %d (err %v)", total, err)
	}

	// A daily set can now go beyond ten answers, but not past twenty.
	var attempt int64
	if err := pool.QueryRow(ctx, `SELECT id FROM daily_attempts`).Scan(&attempt); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO daily_answers (attempt_id, idx, question_id) VALUES ($1, 15, 'sci-1')`, attempt); err != nil {
		t.Fatalf("idx 15 should be allowed: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO daily_answers (attempt_id, idx, question_id) VALUES ($1, 25, 'sci-1')`, attempt); err == nil {
		t.Fatal("idx 25 should be refused")
	}

	// A new player's wallet starts at the defaults.
	exec(`INSERT INTO wallets (user_id) SELECT id FROM users`)
	var lives, coins int
	if err := pool.QueryRow(ctx, `SELECT lives, coins FROM wallets`).Scan(&lives, &coins); err != nil || lives != 5 || coins != 50 {
		t.Fatalf("wallet defaults %d lives, %d coins (err %v)", lives, coins, err)
	}
}

// 0005 drops the drafts the old scheduler pre-built, and nothing an editor or a player has touched.
func TestSettingsMigrationDropsOnlyPreMadeDrafts(t *testing.T) {
	ctx := context.Background()
	pool := testutil.EmptyPool(t)
	dir := filepath.Join(testutil.ModuleRoot(t), "internal", "db", "migrations")

	if _, err := pool.Exec(ctx, `CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"0001_users", "0002_questions", "0003_daily", "0004_game"} {
		sql, err := os.ReadFile(filepath.Join(dir, name+".sql"))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO schema_migrations (version) VALUES ($1)`, name); err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO categories (id, sort_order, icon, name) VALUES ('science', 0, '', '{"en":"Science","am":"ሳይንስ"}')`)
	exec(`INSERT INTO users (display_name) VALUES ('player')`)
	// Dates far from today, so the test doesn't depend on the clock: 2099 is the future, 2020 the past.
	exec(`INSERT INTO daily_sets (day, items, status) VALUES
		('2099-01-01', '[]', 'draft'),       -- pre-made, nobody touched it: dropped
		('2099-01-02', '[]', 'approved'),    -- approved by an editor: kept
		('2099-01-03', '[]', 'draft'),       -- a draft someone has started playing: kept
		('2020-01-01', '[]', 'draft')`) // already over: kept
	exec(`INSERT INTO daily_attempts (user_id, day) SELECT id, '2099-01-03' FROM users`)

	ran, err := db.Migrate(ctx, pool)
	if err != nil || len(ran) < 1 || ran[0] != "0005_settings" { // later migrations may follow it
		t.Fatalf("applied %v (err %v)", ran, err)
	}
	rows, err := pool.Query(ctx, `SELECT day::text FROM daily_sets ORDER BY day`)
	if err != nil {
		t.Fatal(err)
	}
	var days []string
	for rows.Next() {
		var d string
		_ = rows.Scan(&d)
		days = append(days, d)
	}
	rows.Close()
	if want := "[2020-01-01 2099-01-02 2099-01-03]"; fmt.Sprint(days) != want {
		t.Fatalf("days left %v, want %s", days, want)
	}

	// The settings table starts empty, which means the default.
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM settings`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("settings rows %d (err %v)", n, err)
	}
}
