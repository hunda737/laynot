package db_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"laynot/backend/internal/db"
	"laynot/backend/internal/testutil"
)

// 0025 has to count the questions of games played before it, oldest first, and keep their pools.
func TestLiveMemoryMigrationCountsPastGames(t *testing.T) {
	ctx := context.Background()
	pool := testutil.EmptyPool(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
	files, err := filepath.Glob(filepath.Join(testutil.ModuleRoot(t), "internal", "db", "migrations", "*.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		name := strings.TrimSuffix(filepath.Base(f), ".sql")
		if name >= "0025" {
			continue
		}
		sql, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(sql))
		exec(`INSERT INTO schema_migrations (version) VALUES ($1)`, name)
	}
	exec(`INSERT INTO users (display_name) VALUES ('host')`)
	exec(`INSERT INTO categories (id, sort_order, icon, name) VALUES ('old', 99, '', '{"en":"Old","am":"x"}')`)
	exec(`INSERT INTO questions (id, category_id, difficulty, text, choices, fact, status, ord)
		SELECT 'old-' || n, 'old', 'easy', '{"en":"q","am":"q"}',
			'[{"en":"a","am":"a"},{"en":"b","am":"b"},{"en":"c","am":"c"},{"en":"d","am":"d"}]', '{"en":"f","am":"f"}', 'published', 90000 + n FROM generate_series(1, 4) n`)
	exec(`INSERT INTO live_pools (name, created_by, created_at, updated_by, updated_at) SELECT 'Event', id, now(), id, now() FROM users`)
	// The later game was saved first. One question is gone from the bank.
	exec(`INSERT INTO room_games (game_id, code, host_id, pool_id, pool_name, max_players, question_count, created_at, started_at, ended_at, ended, player_count)
		SELECT g.id, '1000', u.id, g.pool, g.name, 8, 7, g.at::timestamptz, g.at::timestamptz, g.at::timestamptz, 'finished', 2
		FROM users u, (VALUES ('late', 7::bigint, 'Event', '2026-12-02'), ('early', NULL, '', '2026-12-01')) AS g (id, pool, name, at)`)
	exec(`INSERT INTO room_game_questions (game_id, idx, question_id, text, right_count, wrong_count, no_answer_count)
		VALUES ('early', 0, 'old-1', '{}', 0, 0, 0), ('early', 1, 'old-2', '{}', 0, 0, 0), ('early', 2, 'gone', '{}', 0, 0, 0),
			('late', 0, 'old-2', '{}', 0, 0, 0), ('late', 1, 'old-3', '{}', 0, 0, 0)`)

	if ran, err := db.Migrate(ctx, pool); err != nil || len(ran) == 0 || ran[0] != "0025_live_question_memory" {
		t.Fatalf("%v %v", ran, err)
	}
	var got string
	if err := pool.QueryRow(ctx, `SELECT string_agg(question_id || '@' || last, ' ' ORDER BY question_id) FROM
		(SELECT question_id, max(draw) AS last FROM live_question_draws GROUP BY 1) d`).Scan(&got); err != nil || got != "old-1@1 old-2@2 old-3@2" {
		t.Fatalf("%q %v", got, err)
	}
	var next int64
	if err := pool.QueryRow(ctx, `SELECT nextval('live_draw_seq')`).Scan(&next); err != nil || next != 3 {
		t.Fatalf("next draw %d %v", next, err)
	}
	if err := pool.QueryRow(ctx, `SELECT string_agg(game_id || ':' || pool_ids::text || pool_names::text, ' ' ORDER BY game_id) FROM room_games`).Scan(&got); err != nil ||
		got != "early:{}{} late:{7}{Event}" {
		t.Fatalf("%q %v", got, err)
	}
}
