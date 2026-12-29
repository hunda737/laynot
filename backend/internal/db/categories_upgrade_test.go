package db_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"laynot/backend/internal/db"
	"laynot/backend/internal/testutil"
)

// 0021 has to give the categories already in use the look the app has always drawn them in, and leave them shown.
func TestFlexibleCategoriesMigrationUpgradesAnExistingBank(t *testing.T) {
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
		name := filepath.Base(f[:len(f)-len(".sql")])
		if name >= "0021" {
			continue
		}
		sql, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(sql))
		exec(`INSERT INTO schema_migrations (version) VALUES ($1)`, name)
	}
	exec(`INSERT INTO categories (id, sort_order, icon, name) VALUES
		('science', 0, 'flask', '{"en":"Science","am":"ሳይንስ"}'), ('flags', 1, 'earth', '{"en":"Flags","am":"ሰንደቅ"}'),
		('other', 2, 'star', '{"en":"Other","am":"ሌላ"}')`)

	if _, err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	var got string
	// Without 'logos', which a later migration adds itself.
	if err := pool.QueryRow(ctx, `SELECT string_agg(id || ':' || icon || ':' || color || ':' || hidden || ':' || (shown_at IS NOT NULL), ' ' ORDER BY sort_order)
		FROM categories WHERE id <> 'logos'`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if want := "science:flask:cyan:false:true flags:earth:red:false:true other:star:slate:false:true"; got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	exec(`UPDATE categories SET sort_order = 2 - sort_order`) // a new order in one statement
}
