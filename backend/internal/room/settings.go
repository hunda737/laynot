package room

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/httpx"
)

// Who may open a live room.
const (
	CreatorsAdmins   = "admins"
	CreatorsEveryone = "everyone"

	settingCreators   = "live_creators"
	settingMaxPlayers = "live_max_players"
	settingQuestions  = "live_questions"
)

// Settings are the live room choices an admin can change without a release.
type Settings struct {
	Creators string `json:"creators"`
	// MaxPlayers is the largest room that can be opened, and the size of a room that doesn't choose one.
	MaxPlayers int `json:"maxPlayers"`
	// The range MaxPlayers may be set to: a game needs MinPlayers, and no room is larger than has been tested.
	MinPlayers int `json:"minPlayers"`
	MaxAllowed int `json:"maxAllowed"`
	// Questions is how many a new room's game has, and the range it may be set to.
	Questions    int `json:"questions"`
	MinQuestions int `json:"minQuestions"`
	MaxQuestions int `json:"maxQuestions"`
}

func readSetting(ctx context.Context, pool *pgxpool.Pool, key string, into any) error {
	var raw []byte
	err := pool.QueryRow(ctx, `SELECT value FROM settings WHERE key = $1`, key).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	_ = json.Unmarshal(raw, into) // a bad value leaves the default in place
	return nil
}

// LoadSettings reads the settings, with the default for anything unset or unreadable. Only admins create
// rooms until an admin says otherwise.
func LoadSettings(ctx context.Context, pool *pgxpool.Pool) (Settings, error) {
	out := Settings{Creators: CreatorsAdmins, MaxPlayers: DefaultMaxPlayers, MinPlayers: MinPlayers, MaxAllowed: MaxPlayers,
		Questions: DefaultQuestions, MinQuestions: MinQuestions, MaxQuestions: MaxQuestions}
	var creators string
	var size, questions int
	if err := readSetting(ctx, pool, settingCreators, &creators); err != nil {
		return out, err
	}
	if err := readSetting(ctx, pool, settingMaxPlayers, &size); err != nil {
		return out, err
	}
	if err := readSetting(ctx, pool, settingQuestions, &questions); err != nil {
		return out, err
	}
	if creators == CreatorsEveryone {
		out.Creators = creators
	}
	if size >= MinPlayers && size <= MaxPlayers {
		out.MaxPlayers = size
	}
	if questions >= MinQuestions && questions <= MaxQuestions {
		out.Questions = questions
	}
	return out, nil
}

func saveSettings(ctx context.Context, pool *pgxpool.Pool, actor int64, creators string, size, questions int, now time.Time) error {
	if creators != CreatorsAdmins && creators != CreatorsEveryone {
		return httpx.BadRequest("creators_invalid", "creators must be admins or everyone")
	}
	if size < MinPlayers || size > MaxPlayers {
		return httpx.BadRequest("max_players_invalid", fmt.Sprintf("maxPlayers must be %d to %d", MinPlayers, MaxPlayers))
	}
	if questions < MinQuestions || questions > MaxQuestions {
		return httpx.BadRequest("questions_invalid", fmt.Sprintf("questions must be %d to %d", MinQuestions, MaxQuestions))
	}
	c, _ := json.Marshal(creators)
	n, _ := json.Marshal(size)
	q, _ := json.Marshal(questions)
	_, err := pool.Exec(ctx, `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $7, $8), ($3, $4, $7, $8), ($5, $6, $7, $8)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
		settingCreators, c, settingMaxPlayers, n, settingQuestions, q, actor, now)
	return err
}
