package server

import (
	"testing"
	"time"
)

// A player's streak comes from the days they played, and the bot reads the same numbers as the app.
func TestStreakFromPlayedDays(t *testing.T) {
	e := newEnv(t)
	s := e.telegramLogin(2201, "p")
	day := func(ago int) string { return e.now().AddDate(0, 0, -ago).Format(time.DateOnly) }
	for _, ago := range []int{2, 1} {
		if _, err := e.pool.Exec(t.Context(), `INSERT INTO daily_attempts (user_id, day, started_at, finished_at, score)
			VALUES ($1, $2::text::date, $3, $3, 100)`, s.User.ID, day(ago), e.now()); err != nil {
			t.Fatal(err)
		}
	}

	var daily struct {
		Streak struct {
			Current, Best int
			LastDay       string
			Days          []string
		}
	}
	e.must(200, "GET", "/v1/daily", s.AccessToken, nil, &daily)
	if daily.Streak.Current != 2 || daily.Streak.Best != 2 || daily.Streak.LastDay != day(1) || len(daily.Streak.Days) != 2 {
		t.Fatalf("app: %+v", daily.Streak)
	}

	ids := map[string]any{"telegramIds": []int64{2201, 9999}}
	e.must(401, "POST", "/v1/internal/telegram/streaks", s.AccessToken, ids, nil)
	var bot struct {
		Players []struct {
			TelegramID int64
			Current    int
			LastDay    string
		}
	}
	e.must(200, "POST", "/v1/internal/telegram/streaks", botAPISecret, ids, &bot)
	if len(bot.Players) != 1 || bot.Players[0].TelegramID != 2201 || bot.Players[0].Current != 2 || bot.Players[0].LastDay != day(1) {
		t.Fatalf("bot: %+v", bot.Players)
	}

	var board struct {
		Top []struct{ Score int }
	}
	e.must(200, "GET", "/v1/internal/weekly/leaderboard", botAPISecret, nil, &board)
	if len(board.Top) != 1 {
		t.Fatalf("board: %+v", board.Top)
	}
}
