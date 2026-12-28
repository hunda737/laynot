// Package dashboard gives staff the numbers for the portal's first page. It only reads.
package dashboard

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/httpx"
)

// PlayDays is how many days of Daily Challenge plays are returned, ending today.
const PlayDays = 7

type Service struct {
	pool *pgxpool.Pool
	tz   *time.Location
	now  func() time.Time
}

func NewService(pool *pgxpool.Pool, tz *time.Location) *Service {
	return &Service{pool: pool, tz: tz, now: time.Now}
}

func (s *Service) SetClock(now func() time.Time) { s.now = now }

// Players counts active accounts with the player role; staff are left out.
type Players struct {
	Total       int `json:"total"`
	NewToday    int `json:"newToday"`
	ActiveToday int `json:"activeToday"`
}

// Todo counts what is waiting for a member of staff.
type Todo struct {
	InReview      int `json:"inReview"`
	OpenReports   int `json:"openReports"`
	PrizesClaimed int `json:"prizesClaimed"` // claimed by the winner, not marked paid
}

// DayPlays is how many people finished one day's Daily Challenge.
type DayPlays struct {
	Day      string `json:"day"`
	Finished int    `json:"finished"`
}

type Summary struct {
	Players Players    `json:"players"`
	Todo    Todo       `json:"todo"`
	Daily   []DayPlays `json:"daily"` // oldest first, today last
}

func (s *Service) Summary(ctx context.Context) (*Summary, error) {
	now := s.now().In(s.tz)
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, s.tz)
	out := &Summary{Daily: make([]DayPlays, 0, PlayDays)}
	err := s.pool.QueryRow(ctx, `SELECT
			count(*),
			count(*) FILTER (WHERE created_at >= $1),
			count(*) FILTER (WHERE last_seen_at >= $1),
			(SELECT count(*) FROM questions WHERE status = 'in_review'),
			(SELECT count(*) FROM question_reports WHERE status = 'open'),
			(SELECT count(*) FROM weekly_prizes WHERE status = 'claimed')
		FROM users WHERE status = 'active' AND role = 'player'`, midnight).Scan(
		&out.Players.Total, &out.Players.NewToday, &out.Players.ActiveToday,
		&out.Todo.InReview, &out.Todo.OpenReports, &out.Todo.PrizesClaimed)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `SELECT d.day::date::text, count(a.id)
		FROM generate_series($1::text::date - ($2::int - 1), $1::text::date, interval '1 day') AS d(day)
		LEFT JOIN daily_attempts a ON a.day = d.day::date AND a.finished_at IS NOT NULL
		GROUP BY d.day ORDER BY d.day`, now.Format(time.DateOnly), PlayDays)
	if err != nil {
		return nil, err
	}
	var p DayPlays
	_, err = pgx.ForEachRow(rows, []any{&p.Day, &p.Finished}, func() error { out.Daily = append(out.Daily, p); return nil })
	return out, err
}

// Mount adds GET /v1/admin/dashboard for editors and admins.
func (s *Service) Mount(mux *http.ServeMux, requireUser, requireEditor func(http.Handler) http.Handler) {
	mux.Handle("GET /v1/admin/dashboard", requireUser(requireEditor(httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		v, err := s.Summary(r.Context())
		if err != nil {
			return err
		}
		return httpx.OK(w, v)
	}))))
}
