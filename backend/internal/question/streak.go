package question

import (
	"context"
	"strconv"

	"laynot/backend/internal/db"
)

// Streak is a player's run of days played. A day counts when they finished the Daily Challenge or turned in
// a daily mini-game, as in the app's `applyDailyPlay`. It is worked out from those records, never stored.
type Streak struct {
	Current int      `json:"current"` // still alive: the last play was today or yesterday
	Best    int      `json:"best"`
	LastDay *string  `json:"lastDay"`
	Days    []string `json:"days"` // the days played among the last seven, oldest first
}

// streakOf reads a player's played days (YYYY-MM-DD, ascending, no repeats) as of today.
func streakOf(days []string, today string) Streak {
	s := Streak{Days: []string{}}
	run, prev := 0, ""
	for _, d := range days {
		if prev != "" && addDays(prev, 1) == d {
			run++
		} else {
			run = 1
		}
		s.Best, prev = max(s.Best, run), d
		if d > addDays(today, -7) {
			s.Days = append(s.Days, d)
		}
	}
	if prev != "" {
		s.LastDay = &prev
		if prev >= addDays(today, -1) {
			s.Current = run
		}
	}
	return s
}

const playedDays = `SELECT user_id, day FROM daily_attempts WHERE finished_at IS NOT NULL
	UNION SELECT user_id, day FROM game_results`

func (s *Service) streak(ctx context.Context, q db.Querier, userID int64) (Streak, error) {
	rows, err := q.Query(ctx, `SELECT day::text FROM (`+playedDays+`) p WHERE user_id = $1 ORDER BY day`, userID)
	if err != nil {
		return Streak{}, err
	}
	defer rows.Close()
	var days []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			return Streak{}, err
		}
		days = append(days, d)
	}
	return streakOf(days, s.Today()), rows.Err()
}

// TelegramStreak is what the bot needs to word a reminder.
type TelegramStreak struct {
	TelegramID int64  `json:"telegramId"`
	Current    int    `json:"current"`
	LastDay    string `json:"lastDay"`
}

// TelegramStreaks answers for those of the given Telegram accounts that have played at all.
func (s *Service) TelegramStreaks(ctx context.Context, telegramIDs []int64) ([]TelegramStreak, error) {
	subjects := make([]string, len(telegramIDs))
	for i, id := range telegramIDs {
		subjects[i] = strconv.FormatInt(id, 10)
	}
	rows, err := s.pool.Query(ctx, `SELECT i.subject::bigint, p.day::text FROM identities i
		JOIN (`+playedDays+`) p ON p.user_id = i.user_id
		WHERE i.provider = 'telegram' AND i.subject = ANY($1) ORDER BY 1, p.day`, subjects)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	today := s.Today()
	out := []TelegramStreak{}
	var id int64
	var days []string
	add := func() {
		if len(days) > 0 {
			st := streakOf(days, today)
			out = append(out, TelegramStreak{TelegramID: id, Current: st.Current, LastDay: *st.LastDay})
		}
	}
	for rows.Next() {
		var next int64
		var d string
		if err := rows.Scan(&next, &d); err != nil {
			return nil, err
		}
		if next != id {
			add()
			id, days = next, nil
		}
		days = append(days, d)
	}
	add()
	return out, rows.Err()
}
