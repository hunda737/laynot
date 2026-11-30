package question

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

const settingDailyCount = "daily_count"

// Settings are the numbers an admin can change without a release.
type Settings struct {
	// DailyCount is how many questions a Daily Challenge has. A day that is already approved keeps its
	// own size; the setting applies to days still being filled in.
	DailyCount    int `json:"dailyCount"`
	MinDailyCount int `json:"minDailyCount"`
	MaxDailyCount int `json:"maxDailyCount"`
}

// DailyTarget reads the questions-per-day setting, or the default when it was never changed. It takes a
// Querier so other packages (pool health) can read it too.
func DailyTarget(ctx context.Context, q db.Querier) (int, error) {
	var raw []byte
	err := q.QueryRow(ctx, `SELECT value FROM settings WHERE key = $1`, settingDailyCount).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultDailyCount, nil
	}
	if err != nil {
		return 0, err
	}
	var n int
	if err := json.Unmarshal(raw, &n); err != nil || n < 1 || n > MaxDailyCount {
		return DefaultDailyCount, nil // a bad value can't break the Daily Challenge
	}
	return n, nil
}

func (s *Service) GetSettings(ctx context.Context) (*Settings, error) {
	n, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	return &Settings{DailyCount: n, MinDailyCount: 1, MaxDailyCount: MaxDailyCount}, nil
}

// UpdateSettings changes the questions-per-day setting. Only an admin can: it changes the wanted size of
// every day that isn't approved yet.
func (s *Service) UpdateSettings(ctx context.Context, actor auth.Principal, dailyCount int) (*Settings, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can change the Daily Challenge settings")
	}
	if dailyCount < 1 || dailyCount > MaxDailyCount {
		return nil, httpx.BadRequest("daily_count_invalid", fmt.Sprintf("dailyCount must be 1 to %d", MaxDailyCount))
	}
	b, _ := json.Marshal(dailyCount)
	if _, err := s.pool.Exec(ctx, `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = $4`,
		settingDailyCount, b, actor.UserID, s.now()); err != nil {
		return nil, err
	}
	return s.GetSettings(ctx)
}
