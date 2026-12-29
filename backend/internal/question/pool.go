package question

import "fmt"

// Starting values to tune with real data.
const (
	// ReleaseDays is how long after its day a Daily Challenge question joins category play. Until
	// then, players who ground the category would see the daily answers before the leaderboard closes.
	ReleaseDays = 30
	// MinPlayable is how many servable questions a category needs before Topic Play offers it.
	MinPlayable = 30
)

// ServableSQL is readySQL for a category players can see: no new game picks from a hidden one.
func ServableSQL(now, today, release string) string {
	return readySQL(now, today, release) + ` AND ` + NotHidden
}

// readySQL is the condition for "category play may serve this question" on a questions row aliased q:
// published, not expired, not held back for the Daily Challenge, and not reserved for Live Rooms. A daily
// question joins the pool ReleaseDays after its day, unless it is scheduled again. The arguments are the placeholders to use
// for now (timestamptz), today (text YYYY-MM-DD) and ReleaseDays (int).
func readySQL(now, today, release string) string {
	return fmt.Sprintf(`q.status = 'published'
	AND (q.expires_at IS NULL OR q.expires_at > %[1]s)
	AND (NOT q.daily_eligible OR (q.last_daily_day IS NOT NULL AND q.last_daily_day <= %[2]s::text::date - %[3]s::int))
	AND NOT EXISTS (SELECT 1 FROM daily_sets d WHERE d.day >= %[2]s::text::date
		AND d.items @> jsonb_build_array(jsonb_build_object('questionId', q.id)))
	AND `+notPooled, now, today, release)
}

// LevelSQL is the level a question is served at, for a questions row aliased q: the editor's when it is
// locked, otherwise what real answers say once there are enough of them, otherwise the editor's guess.
const LevelSQL = `CASE WHEN NOT q.level_locked AND q.measured_level IS NOT NULL THEN q.measured_level ELSE q.difficulty END`

// DailyPerLevel is how many questions of each level one daily set of n questions uses.
func DailyPerLevel(n int) map[string]int {
	out := map[string]int{}
	for _, m := range DailyMixFor(n) {
		out[m.Level] = m.Count
	}
	return out
}
