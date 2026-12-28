// Package user covers accounts: Telegram and phone sign-in, sessions, the profile, linking a phone,
// deleting an account, and the admin user list.
package user

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/db"
)

type TelegramLink struct {
	ID       int64  `json:"id"`
	Username string `json:"username,omitempty"`
}

type User struct {
	ID          int64         `json:"id"`
	DisplayName string        `json:"displayName"`
	Phone       *string       `json:"phone"`
	Lang        string        `json:"lang"`
	TZOffset    int           `json:"tzOffset"`
	Adult       bool          `json:"adult"`
	Role        string        `json:"role"`
	Status      string        `json:"status"`
	Telegram    *TelegramLink `json:"telegram"`
	Username    *string       `json:"username,omitempty"` // staff who can sign in to the portal with a password
	CreatedAt   time.Time     `json:"createdAt"`
	LastSeenAt  time.Time     `json:"lastSeenAt"`
}

var errNoUser = errors.New("user not found")

const userCols = `u.id, u.display_name, u.phone, u.lang, u.tz_offset, u.adult, u.role, u.status,
	u.created_at, u.last_seen_at, i.subject, i.profile->>'username', l.username`

const userFrom = ` FROM users u
	LEFT JOIN identities i ON i.user_id = u.id AND i.provider = 'telegram'
	LEFT JOIN staff_logins l ON l.user_id = u.id`

func scanUser(row pgx.Row) (*User, error) {
	var u User
	var tgID, tgUser *string
	err := row.Scan(&u.ID, &u.DisplayName, &u.Phone, &u.Lang, &u.TZOffset, &u.Adult, &u.Role, &u.Status,
		&u.CreatedAt, &u.LastSeenAt, &tgID, &tgUser, &u.Username)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNoUser
	}
	if err != nil {
		return nil, err
	}
	if tgID != nil {
		id, _ := strconv.ParseInt(*tgID, 10, 64)
		u.Telegram = &TelegramLink{ID: id}
		if tgUser != nil {
			u.Telegram.Username = *tgUser
		}
	}
	return &u, nil
}

func getUser(ctx context.Context, q db.Querier, id int64) (*User, error) {
	return scanUser(q.QueryRow(ctx, `SELECT `+userCols+userFrom+` WHERE u.id = $1`, id))
}

func getUserByPhone(ctx context.Context, q db.Querier, phone string) (*User, error) {
	return scanUser(q.QueryRow(ctx, `SELECT `+userCols+userFrom+` WHERE u.phone = $1`, phone))
}

// lockUser takes a row lock on the user so concurrent links and merges serialize.
func lockUser(ctx context.Context, q db.Querier, id int64) error {
	var got int64
	err := q.QueryRow(ctx, `SELECT id FROM users WHERE id = $1 FOR UPDATE`, id).Scan(&got)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNoUser
	}
	return err
}

func userIDByPhone(ctx context.Context, q db.Querier, phone string) (int64, error) {
	var id int64
	err := q.QueryRow(ctx, `SELECT id FROM users WHERE phone = $1`, phone).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, errNoUser
	}
	return id, err
}

func userIDByTelegram(ctx context.Context, q db.Querier, tgID int64) (int64, error) {
	var id int64
	err := q.QueryRow(ctx, `SELECT user_id FROM identities WHERE provider = 'telegram' AND subject = $1`,
		strconv.FormatInt(tgID, 10)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, errNoUser
	}
	return id, err
}

func insertUser(ctx context.Context, q db.Querier, name, lang string, phone *string) (int64, error) {
	var id int64
	err := q.QueryRow(ctx, `
		INSERT INTO users (display_name, lang, phone, phone_verified_at)
		VALUES ($1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END)
		RETURNING id`, name, lang, phone).Scan(&id)
	return id, err
}

func telegramProfile(tg telegramProfileFields) []byte {
	b, _ := json.Marshal(tg)
	return b
}

type telegramProfileFields struct {
	Username  string `json:"username,omitempty"`
	FirstName string `json:"first_name,omitempty"`
	LastName  string `json:"last_name,omitempty"`
}

func touch(ctx context.Context, q db.Querier, id int64) error {
	_, err := q.Exec(ctx, `UPDATE users SET last_seen_at = now() WHERE id = $1`, id)
	return err
}

func setRole(ctx context.Context, q db.Querier, id int64, role string) error {
	_, err := q.Exec(ctx, `UPDATE users SET role = $2 WHERE id = $1`, id, role)
	return err
}

func revokeAllTokens(ctx context.Context, q db.Querier, userID int64) error {
	_, err := q.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, userID)
	return err
}

func insertRefreshToken(ctx context.Context, q db.Querier, userID int64, family string, hash []byte, ua string, exp time.Time) error {
	_, err := q.Exec(ctx, `
		INSERT INTO refresh_tokens (user_id, family_id, token_hash, user_agent, expires_at)
		VALUES ($1, $2, $3, $4, $5)`, userID, family, hash, ua, exp)
	return err
}
