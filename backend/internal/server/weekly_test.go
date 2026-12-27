package server

import (
	"context"
	"fmt"
	"testing"
)

type weekLine struct {
	Rank       int    `json:"rank"`
	Name       string `json:"name"`
	Score      int    `json:"score"`
	Correct    int    `json:"correct"`
	TotalMs    int    `json:"totalMs"`
	DaysPlayed int    `json:"daysPlayed"`
	Me         bool   `json:"me"`
}

type weekBoard struct {
	WeekStart string     `json:"weekStart"`
	WeekEnd   string     `json:"weekEnd"`
	Final     bool       `json:"final"`
	Players   int        `json:"players"`
	Top       []weekLine `json:"top"`
	Me        *weekLine  `json:"me"`
}

func TestWeeklyLeaderboard(t *testing.T) {
	e := newEnv(t) // the clock reads Thursday 2026-11-26, so this week is Mon 23 Nov - Sun 29 Nov
	ctx := context.Background()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := e.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	// finish records a finished attempt straight in the table; playing seven full days isn't the point.
	finish := func(userID int64, day string, score, totalMs int, flagged bool) {
		t.Helper()
		exec(`INSERT INTO daily_attempts (user_id, day, finished_at, score, correct, total_ms, flagged)
			VALUES ($1, $2::text::date, now(), $3, $3 / 10, $4, $5)`, userID, day, score, totalMs, flagged)
	}
	lastWeek := []string{"2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"}

	login := func(tg int64, name string) (string, int64) {
		s := e.telegramLogin(tg, name)
		return s.AccessToken, s.User.ID
	}
	tokA, idA := login(4001, "ayele")  // seven days, only the best five count
	tokB, idB := login(4002, "bekele") // four days, ties with A on score but is faster
	tokC, idC := login(4003, "chala")  // one great day
	tokD, idD := login(4004, "dawit")  // flagged as automated
	_, idE := login(4005, "eshete")    // banned
	tokF, idF := login(4006, "fikir")  // dead heat with B
	tokG, idG := login(4007, "girma")  // started a day but never finished it
	tokH, _ := login(4008, "hana")     // didn't play

	e.must(401, "GET", "/v1/weekly/leaderboard", "", nil, nil)

	// Nobody has played yet.
	var board weekBoard
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard", tokH, nil, &board)
	if board.WeekStart != "2026-11-23" || board.WeekEnd != "2026-11-29" || board.Final ||
		board.Players != 0 || len(board.Top) != 0 || board.Me != nil {
		t.Fatalf("an empty week: %+v", board)
	}

	// A: 100+90+80+70+60 count (400); the 50 and 40 are dropped, but all seven days show as played.
	for i, score := range []int{100, 90, 80, 70, 60, 50, 40} {
		finish(idA, lastWeek[i], score, 10_000, false)
	}
	for i := 0; i < 4; i++ { // B: 4 x 100 = 400 in less time
		finish(idB, lastWeek[i], 100, 9_000, false)
	}
	for i := 0; i < 4; i++ { // F: exactly B's week
		finish(idF, lastWeek[i], 100, 9_000, false)
	}
	finish(idC, lastWeek[2], 500, 20_000, false)
	for i := 0; i < 3; i++ {
		finish(idD, lastWeek[i], 1000, 5_000, true)
	}
	finish(idE, lastWeek[0], 900, 5_000, false)
	exec(`UPDATE users SET status = 'banned' WHERE id = $1`, idE)
	exec(`INSERT INTO daily_attempts (user_id, day, score) VALUES ($1, '2026-11-17', 999)`, idG) // never finished

	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-18", tokA, nil, &board) // any day of the week works
	if board.WeekStart != "2026-11-16" || board.WeekEnd != "2026-11-22" || !board.Final {
		t.Fatalf("week: %+v", board)
	}
	// 4 players count: C, B, F and A. D is flagged, E is banned and G never finished a day.
	if board.Players != 4 || len(board.Top) != 4 {
		t.Fatalf("players: %+v", board)
	}
	want := []struct {
		name         string
		rank, score  int
		days, totalM int
	}{
		{"chala", 1, 500, 1, 20_000},
		{"bekele", 2, 400, 4, 36_000}, // B and F are dead level: same score, same time, same rank
		{"fikir", 2, 400, 4, 36_000},
		{"ayele", 4, 400, 7, 50_000}, // same score as B, but slower
	}
	for i, w := range want {
		g := board.Top[i]
		if g.Name != w.name || g.Rank != w.rank || g.Score != w.score || g.DaysPlayed != w.days || g.TotalMs != w.totalM {
			t.Fatalf("line %d: got %+v, want %+v", i, g, w)
		}
	}
	if !board.Top[3].Me || board.Top[0].Me {
		t.Fatalf("me flags: %+v", board.Top)
	}
	if board.Top[3].Correct != 40 || board.Me == nil || board.Me.Rank != 4 || board.Me.Score != 400 || board.Me.DaysPlayed != 7 {
		t.Fatalf("me: %+v / %+v", board.Top[3], board.Me)
	}

	// The flagged player isn't on the board, but still sees a rank worked out from their own record.
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-16", tokD, nil, &board)
	for _, line := range board.Top {
		if line.Me || line.Name == "dawit" {
			t.Fatalf("a flagged player is on the board: %+v", board.Top)
		}
	}
	if board.Me == nil || board.Me.Rank != 1 || board.Me.Score != 3000 || board.Me.DaysPlayed != 3 {
		t.Fatalf("flagged player's own line: %+v", board.Me)
	}
	// Players who didn't finish a day, or didn't play, have no line.
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-16", tokG, nil, &board)
	if board.Me != nil {
		t.Fatalf("an unfinished day isn't a day played: %+v", board.Me)
	}
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-16", tokH, nil, &board)
	if board.Me != nil || board.Players != 4 {
		t.Fatalf("a player with no days: %+v", board)
	}
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-16", tokC, nil, &board)
	if board.Me == nil || board.Me.Rank != 1 {
		t.Fatalf("leader: %+v", board.Me)
	}
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-16", tokB, nil, &board)
	if board.Me == nil || board.Me.Rank != 2 {
		t.Fatalf("shared second place: %+v", board.Me)
	}
	_ = tokF

	// This week is still going, and a week that hasn't started or isn't a date is refused.
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard", tokA, nil, &board)
	if board.WeekStart != "2026-11-23" || board.Final || board.Players != 0 {
		t.Fatalf("this week: %+v", board)
	}
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-29", tokA, nil, &board) // Sunday of this week
	if board.WeekStart != "2026-11-23" {
		t.Fatalf("a Sunday belongs to the week before it: %+v", board)
	}
	e.must(400, "GET", "/v1/weekly/leaderboard?week=2026-11-30", tokA, nil, nil)
	e.must(400, "GET", "/v1/weekly/leaderboard?week=nonsense", tokA, nil, nil)
	e.must(400, "GET", "/v1/weekly/leaderboard?week=2019-12-30", tokA, nil, nil)

	// Only the top 50 are listed; a player below that still gets their own rank.
	for i := 0; i < 50; i++ {
		_, id := login(int64(5000+i), fmt.Sprintf("filler%02d", i))
		finish(id, lastWeek[0], 600+i, 8_000, false)
	}
	board = weekBoard{}
	e.must(200, "GET", "/v1/weekly/leaderboard?week=2026-11-16", tokA, nil, &board)
	if board.Players != 54 || len(board.Top) != 50 {
		t.Fatalf("top 50: players=%d listed=%d", board.Players, len(board.Top))
	}
	for _, line := range board.Top {
		if line.Me {
			t.Fatal("player A should be outside the top 50")
		}
	}
	if board.Top[0].Score != 649 || board.Top[0].Rank != 1 {
		t.Fatalf("leader: %+v", board.Top[0])
	}
	if board.Me == nil || board.Me.Rank != 54 { // ahead of A: 50 fillers, then C, B and F
		t.Fatalf("A's rank below the cut: %+v", board.Me)
	}
}
