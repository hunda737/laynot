package user

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// How many wrong passwords are allowed in 15 minutes. The username limit is wide so that a stranger can't
// easily lock out a member of staff, who can also still sign in with a Telegram code.
const (
	triesPerUserAndIP = 5
	triesPerIP        = 20
	triesPerUser      = 50
)

var (
	errLoginInvalid  = httpx.NewError(http.StatusUnauthorized, "login_invalid", "Wrong username or password")
	errPasswordWrong = httpx.BadRequest("password_wrong", "your current password is wrong")
	errUsernameBad   = httpx.BadRequest("username_invalid", "the username must be 3 to 32 letters, digits, dots, dashes or underscores")
	errUsernameTaken = httpx.Conflict("username_taken", "someone else has that username")
	errNotStaff      = httpx.Conflict("not_staff", "only active editors and admins can have a password")
)

func isStaff(u *User) bool {
	return u.Status == "active" && (u.Role == auth.RoleEditor || u.Role == auth.RoleAdmin)
}

// startTry counts a try before the password is checked, so tries sent together can't all pass the limit.
// clearTries forgets it when the password was right.
func (s *Service) startTry(ctx context.Context, username, ip string) error {
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		// One lock for every sign-in: they are rare, it is held briefly, and both limits need it.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('staff_login'))`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM staff_login_failures WHERE created_at < now() - interval '1 hour'`); err != nil {
			return err
		}
		var both, byIP, byUser int
		if err := tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE username = $1 AND ip = $2),
				count(*) FILTER (WHERE ip = $2), count(*) FILTER (WHERE username = $1 AND $1 <> '')
			FROM staff_login_failures
			WHERE (username = $1 OR ip = $2) AND created_at > now() - interval '15 minutes'`, username, ip).
			Scan(&both, &byIP, &byUser); err != nil {
			return err
		}
		if both >= triesPerUserAndIP || byIP >= triesPerIP || byUser >= triesPerUser {
			return httpx.TooMany("too many wrong passwords, try again in 15 minutes")
		}
		_, err := tx.Exec(ctx, `INSERT INTO staff_login_failures (username, ip) VALUES ($1, $2)`, username, ip)
		return err
	})
}

func clearTries(ctx context.Context, q db.Querier, username, ip string) error {
	_, err := q.Exec(ctx, `DELETE FROM staff_login_failures WHERE username = $1 AND ip = $2`, username, ip)
	return err
}

// LoginPassword signs a member of staff in to the admin portal. Every refusal reads the same.
func (s *Service) LoginPassword(ctx context.Context, rawUsername, password, ip, ua string) (*Session, error) {
	username, ok := auth.NormalizeUsername(rawUsername)
	if !ok {
		username = ""
	}
	if err := s.startTry(ctx, username, ip); err != nil {
		return nil, err
	}
	if password == "" || utf8.RuneCountInString(password) > auth.PasswordMax {
		return nil, errLoginInvalid
	}
	var id int64
	var hash string
	err := s.pool.QueryRow(ctx, `SELECT l.user_id, l.password_hash FROM staff_logins l JOIN users u ON u.id = l.user_id
		WHERE l.username = $1 AND u.status = 'active' AND u.role IN ('editor', 'admin')`, username).Scan(&id, &hash)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	match, err := auth.PasswordMatches(ctx, password, hash)
	if err != nil {
		return nil, err
	}
	if !match {
		return nil, errLoginInvalid
	}

	var sess *Session
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		// The account may have changed while the password was being checked.
		if err := lockUser(ctx, tx, id); err != nil {
			return err
		}
		u, err := getUser(ctx, tx, id)
		if err != nil {
			return err
		}
		var same bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM staff_logins WHERE user_id = $1 AND password_hash = $2)`, id, hash).Scan(&same); err != nil {
			return err
		}
		if !same || !isStaff(u) {
			return errLoginInvalid
		}
		if err := clearTries(ctx, tx, username, ip); err != nil {
			return err
		}
		if err := touch(ctx, tx, id); err != nil {
			return err
		}
		sess, err = s.issue(ctx, tx, id, "", ua)
		return err
	})
	return sess, err
}

// checkNew validates a username and password somebody wants to use and hashes the password.
func checkNew(ctx context.Context, rawUsername, password string) (username, hash string, err error) {
	username, ok := auth.NormalizeUsername(rawUsername)
	if !ok {
		return "", "", errUsernameBad
	}
	if msg := auth.PasswordProblem(username, password); msg != "" {
		return "", "", httpx.BadRequest("password_weak", msg)
	}
	hash, err = auth.HashPassword(ctx, password)
	return username, hash, err
}

// saveLogin writes a login for an account that must be staff, and ends its sessions.
func saveLogin(ctx context.Context, tx pgx.Tx, id int64, username, hash string, by *int64) error {
	if err := lockUser(ctx, tx, id); err != nil {
		if errors.Is(err, errNoUser) {
			return httpx.NotFound("user not found")
		}
		return err
	}
	u, err := getUser(ctx, tx, id)
	if err != nil {
		return err
	}
	if !isStaff(u) {
		return errNotStaff
	}
	_, err = tx.Exec(ctx, `INSERT INTO staff_logins (user_id, username, password_hash, updated_by) VALUES ($1, $2, $3, $4)
		ON CONFLICT (user_id) DO UPDATE SET username = $2, password_hash = $3, updated_by = $4, updated_at = now()`, id, username, hash, by)
	if isUniqueViolation(err) {
		return errUsernameTaken
	}
	if err != nil {
		return err
	}
	return revokeAllTokens(ctx, tx, id)
}

// OwnPassword is a member of staff setting their own password. Username is only read the first time, and
// Current only after that.
type OwnPassword struct {
	Username string `json:"username"`
	Current  string `json:"currentPassword"`
	New      string `json:"newPassword"`
}

// SetOwnPassword ends every session of the account and returns a new one for the caller.
func (s *Service) SetOwnPassword(ctx context.Context, id int64, p OwnPassword, ip, ua string) (*Session, error) {
	var username, old string
	err := s.pool.QueryRow(ctx, `SELECT username, password_hash FROM staff_logins WHERE user_id = $1`, id).Scan(&username, &old)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if old != "" {
		p.Username = username
		if err := s.startTry(ctx, username, ip); err != nil {
			return nil, err
		}
		if utf8.RuneCountInString(p.Current) > auth.PasswordMax {
			return nil, errPasswordWrong
		}
		match, err := auth.PasswordMatches(ctx, p.Current, old)
		if err != nil {
			return nil, err
		}
		if !match {
			return nil, errPasswordWrong
		}
		if err := clearTries(ctx, s.pool, username, ip); err != nil {
			return nil, err
		}
	}
	username, hash, err := checkNew(ctx, p.Username, p.New)
	if err != nil {
		return nil, err
	}
	var sess *Session
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockUser(ctx, tx, id); err != nil {
			return err
		}
		var now string
		if err := tx.QueryRow(ctx, `SELECT coalesce((SELECT password_hash FROM staff_logins WHERE user_id = $1), '')`, id).Scan(&now); err != nil {
			return err
		}
		if now != old {
			return httpx.Conflict("password_changed", "your password was changed meanwhile, try again")
		}
		if err := saveLogin(ctx, tx, id, username, hash, &id); err != nil {
			return err
		}
		sess, err = s.issue(ctx, tx, id, "", ua)
		return err
	})
	return sess, err
}

// SetLogin is an admin giving someone else a username and password. That person is signed out everywhere.
func (s *Service) SetLogin(ctx context.Context, actor auth.Principal, id int64, rawUsername, password string) (*User, error) {
	if id == actor.UserID {
		return nil, httpx.BadRequest("self_edit", "use Change password for your own login")
	}
	username, hash, err := checkNew(ctx, rawUsername, password)
	if err != nil {
		return nil, err
	}
	if err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		return saveLogin(ctx, tx, id, username, hash, &actor.UserID)
	}); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// RemoveLogin takes someone's username and password away and signs them out. They can still use a Telegram code.
func (s *Service) RemoveLogin(ctx context.Context, actor auth.Principal, id int64) (*User, error) {
	if id == actor.UserID {
		return nil, httpx.BadRequest("self_edit", "you can't remove your own login")
	}
	if err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := deleteLogin(ctx, tx, id); err != nil {
			return err
		}
		return revokeAllTokens(ctx, tx, id)
	}); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

func deleteLogin(ctx context.Context, q db.Querier, id int64) error {
	_, err := q.Exec(ctx, `DELETE FROM staff_logins WHERE user_id = $1`, id)
	return err
}

// SetPasswordCLI is `laynot set-password`: it resets the password of an existing username, or gives the
// staff account userID one, or (userID 0) creates a new admin account. It returns the account.
func (s *Service) SetPasswordCLI(ctx context.Context, rawUsername, password string, userID int64) (id int64, created bool, err error) {
	username, hash, err := checkNew(ctx, rawUsername, password)
	if err != nil {
		return 0, false, err
	}
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT user_id FROM staff_logins WHERE username = $1`, username).Scan(&id)
		switch {
		case err == nil:
			if userID != 0 && userID != id {
				return fmt.Errorf("the username %q belongs to user %d", username, id)
			}
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		case userID != 0:
			id = userID
		default:
			created = true
			if id, err = insertUser(ctx, tx, username, "en", nil); err != nil {
				return err
			}
			if err := setRole(ctx, tx, id, auth.RoleAdmin); err != nil {
				return err
			}
		}
		if err := saveLogin(ctx, tx, id, username, hash, nil); err != nil {
			return err
		}
		// Whoever runs this may have been locked out by wrong tries.
		_, err = tx.Exec(ctx, `DELETE FROM staff_login_failures WHERE username = $1`, username)
		return err
	})
	return id, created, err
}
