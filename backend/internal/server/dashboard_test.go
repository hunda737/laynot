package server

import (
	"testing"
	"time"

	"laynot/backend/internal/dashboard"
)

func TestDashboard(t *testing.T) {
	e := newEnv(t)
	e.seed()
	const path = "/v1/admin/dashboard"
	editor := e.phoneLogin("0944200001")
	e.promote(editor.User.ID, "editor")
	player := e.phoneLogin("0944200002")
	old := e.phoneLogin("0944200003")
	get := func() (s dashboard.Summary) {
		t.Helper()
		e.must(200, "GET", path, editor.AccessToken, nil, &s)
		return s
	}

	e.must(401, "GET", path, "", nil, nil)
	e.must(403, "GET", path, player.AccessToken, nil, nil)

	e.exec(`UPDATE users SET created_at = $2, last_seen_at = $2 WHERE id = $1`, old.User.ID, e.now().Add(-72*time.Hour))
	before := get()
	if p := before.Players; p.Total != 2 || p.NewToday != 1 || p.ActiveToday != 1 {
		t.Fatalf("players = %+v, want 2 in all, 1 new, 1 active (staff left out)", p)
	}
	if before.Todo != (dashboard.Todo{}) || len(before.Daily) != dashboard.PlayDays {
		t.Fatalf("quiet day = %+v", before)
	}

	var q qBody
	e.must(201, "POST", "/v1/admin/questions", editor.AccessToken, newQuestion(), &q)
	e.must(200, "POST", "/v1/admin/questions/"+q.ID+"/submit", editor.AccessToken, nil, nil)
	e.exec(`INSERT INTO question_reports (question_id, user_id, reason) VALUES ($1, $2, 'typo')`, q.ID, player.User.ID)
	today := before.Daily[len(before.Daily)-1].Day
	first := before.Daily[0].Day
	for _, a := range []struct {
		user int64
		day  string
		done bool
	}{{player.User.ID, today, true}, {old.User.ID, today, false}, {player.User.ID, first, true}, {old.User.ID, first, true}} {
		e.exec(`INSERT INTO daily_attempts (user_id, day, finished_at) VALUES ($1, $2::text::date, CASE WHEN $3 THEN now() END)`, a.user, a.day, a.done)
	}

	after := get()
	if after.Todo != (dashboard.Todo{InReview: 1, OpenReports: 1}) {
		t.Fatalf("todo = %+v", after.Todo)
	}
	if after.Daily[0].Finished != 2 || after.Daily[6].Finished != 1 || after.Daily[3].Finished != 0 {
		t.Fatalf("daily = %+v, want 2 on the first day and 1 today (an unfinished run doesn't count)", after.Daily)
	}
}
