package question

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/httpx"
)

// BoardEntry is one line of the daily leaderboard.
type BoardEntry struct {
	Rank    int    `json:"rank"`
	Name    string `json:"name"`
	Score   int    `json:"score"`
	Correct int    `json:"correct"`
	TotalMs int    `json:"totalMs"`
	Me      bool   `json:"me,omitempty"`
}

type Board struct {
	Day     string       `json:"day"`
	Number  int          `json:"number"`
	Players int          `json:"players"` // finished and counted
	Top     []BoardEntry `json:"top"`
	Me      *BoardEntry  `json:"me"` // nil until the player has finished the day
}

const boardSize = 50

// Leaderboard ranks a day's finished attempts by score, then by total time. Everyone answered the
// same questions, which is what makes the ranking fair. Attempts flagged as automated are left out;
// the flagged player still sees a rank, worked out the same way, so the flag isn't given away.
func (s *Service) Leaderboard(ctx context.Context, userID int64, day string) (*Board, error) {
	today := s.Today()
	if day == "" {
		day = today
	}
	if err := parseDay(day); err != nil {
		return nil, err
	}
	if day > today {
		return nil, httpx.BadRequest("day_invalid", "that day hasn't started")
	}
	if t, _ := time.Parse(time.DateOnly, day); t.Before(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)) {
		return nil, httpx.BadRequest("day_invalid", "that day is too far back")
	}
	b := &Board{Day: day, Number: DailyNumber(day), Top: []BoardEntry{}}

	rows, err := s.pool.Query(ctx, `SELECT rank() OVER (ORDER BY a.score DESC, a.total_ms ASC),
			a.user_id, u.display_name, a.score, a.correct, a.total_ms
		FROM daily_attempts a JOIN users u ON u.id = a.user_id
		WHERE a.day = $1::text::date AND a.finished_at IS NOT NULL AND NOT a.flagged AND u.status = 'active'
		ORDER BY 1, a.user_id LIMIT $2`, day, boardSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var e BoardEntry
		var id int64
		if err := rows.Scan(&e.Rank, &id, &e.Name, &e.Score, &e.Correct, &e.TotalMs); err != nil {
			return nil, err
		}
		e.Me = id == userID
		b.Top = append(b.Top, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM daily_attempts a JOIN users u ON u.id = a.user_id
		WHERE a.day = $1::text::date AND a.finished_at IS NOT NULL AND NOT a.flagged AND u.status = 'active'`, day).
		Scan(&b.Players); err != nil {
		return nil, err
	}

	var me BoardEntry
	var name string
	err = s.pool.QueryRow(ctx, `SELECT u.display_name, a.score, a.correct, a.total_ms,
			1 + (SELECT count(*) FROM daily_attempts o JOIN users ou ON ou.id = o.user_id
				WHERE o.day = a.day AND o.finished_at IS NOT NULL AND NOT o.flagged AND ou.status = 'active'
				AND (o.score > a.score OR (o.score = a.score AND o.total_ms < a.total_ms)))
		FROM daily_attempts a JOIN users u ON u.id = a.user_id
		WHERE a.user_id = $1 AND a.day = $2::text::date AND a.finished_at IS NOT NULL`, userID, day).
		Scan(&name, &me.Score, &me.Correct, &me.TotalMs, &me.Rank)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if err == nil {
		me.Name, me.Me = name, true
		b.Me = &me
	}
	return b, nil
}

// Exposure says how many players have already seen a question.
type Exposure struct {
	Players int `json:"players"`
}

// Exposure counts the players who have seen a question (or a duplicate of it). Reserving a question
// many players have seen for the Daily Challenge gives them an edge, so editors are told.
func (s *Service) Exposure(ctx context.Context, questionID string) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, `SELECT count(*) FROM player_seen WHERE seen_key =
		(SELECT coalesce(group_id, id) FROM questions WHERE id = $1)`, questionID).Scan(&n)
	return n, err
}
