package user

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/config"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

type Service struct {
	pool   *pgxpool.Pool
	cfg    *config.Config
	tokens *auth.Tokens
	codes  auth.CodeSender
	now    func() time.Time
}

func NewService(pool *pgxpool.Pool, cfg *config.Config, tokens *auth.Tokens, codes auth.CodeSender) *Service {
	return &Service{pool: pool, cfg: cfg, tokens: tokens, codes: codes, now: time.Now}
}

// Session is what every sign-in returns.
type Session struct {
	AccessToken           string    `json:"accessToken"`
	AccessTokenExpiresAt  time.Time `json:"accessTokenExpiresAt"`
	RefreshToken          string    `json:"refreshToken"`
	RefreshTokenExpiresAt time.Time `json:"refreshTokenExpiresAt"`
	User                  *User     `json:"user"`
	IsNew                 bool      `json:"isNew"`
	// Set when verifying a phone moved this sign-in onto the account that already owned the phone.
	Merged bool `json:"merged,omitempty"`
}

var (
	errOTPInvalid   = httpx.BadRequest("otp_invalid", "that code is wrong or has expired")
	errBadPhone     = httpx.BadRequest("phone_invalid", "enter an Ethiopian mobile number, e.g. +251 9XX XXX XXX")
	errTokenInvalid = httpx.NewError(http.StatusUnauthorized, "token_invalid", "refresh token is invalid or expired")
	errPhoneInUse   = httpx.Conflict("phone_in_use", "this number belongs to another account")
	errPhoneLocked  = httpx.Conflict("phone_locked", "the number on this account can't be changed")

	errPhoneCodesOff = httpx.NewError(http.StatusForbidden, "phone_codes_off", "share your phone number in Telegram instead")

	errAccountClosed = httpx.NewError(http.StatusUnauthorized, "token_invalid", "account no longer exists")
)

// issue creates a refresh token (in a new family when family is "") and an access token.
func (s *Service) issue(ctx context.Context, q db.Querier, userID int64, family, ua string) (*Session, error) {
	u, err := getUser(ctx, q, userID)
	if err != nil {
		return nil, err
	}
	if family == "" {
		family = newUUID()
	}
	refresh, hash := auth.NewRefreshToken()
	refreshExp := s.now().Add(auth.RefreshTTL)
	if err := insertRefreshToken(ctx, q, userID, family, hash, truncate(ua, 200), refreshExp); err != nil {
		return nil, err
	}
	access, accessExp, err := s.tokens.Access(userID, u.Role)
	if err != nil {
		return nil, err
	}
	return &Session{
		AccessToken: access, AccessTokenExpiresAt: accessExp,
		RefreshToken: refresh, RefreshTokenExpiresAt: refreshExp,
		User: u,
	}, nil
}

// --- Telegram -------------------------------------------------------------------------------

// TelegramPerson is who Telegram says someone is: from signed launch data, or from a message to our bot.
type TelegramPerson struct {
	ID           int64
	Username     string
	FirstName    string
	LastName     string
	LanguageCode string
}

// ensureTelegramUser finds the account signed in with that Telegram id and refreshes its Telegram profile,
// or creates it. Two at once race on the identity's primary key: retry on a unique violation.
func ensureTelegramUser(ctx context.Context, tx pgx.Tx, tg TelegramPerson) (id int64, isNew bool, err error) {
	profile := telegramProfile(telegramProfileFields{Username: tg.Username, FirstName: tg.FirstName, LastName: tg.LastName})
	subject := strconv.FormatInt(tg.ID, 10)
	id, err = userIDByTelegram(ctx, tx, tg.ID)
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE identities SET profile = $2, updated_at = now()
			WHERE provider = 'telegram' AND subject = $1`, subject, profile)
		return id, false, err
	}
	if !errors.Is(err, errNoUser) {
		return 0, false, err
	}
	lang := "en"
	if tg.LanguageCode == "am" {
		lang = "am"
	}
	name := strings.TrimSpace(tg.FirstName + " " + tg.LastName)
	if id, err = insertUser(ctx, tx, truncate(name, 40), lang, nil); err != nil {
		return 0, false, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO identities (user_id, provider, subject, profile)
		VALUES ($1, 'telegram', $2, $3)`, id, subject, profile)
	return id, true, err
}

func (s *Service) LoginTelegram(ctx context.Context, initData, ua string) (*Session, error) {
	tg, ok := auth.VerifyInitData(initData, s.cfg.BotToken, s.now())
	if !ok {
		return nil, httpx.NewError(http.StatusUnauthorized, "init_data_invalid", "Telegram sign-in data is invalid or expired")
	}

	var sess *Session
	// Two first logins at once race on the identity's primary key; the loser retries and finds it.
	for attempt := 0; attempt < 2; attempt++ {
		err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
			id, isNew, err := ensureTelegramUser(ctx, tx, TelegramPerson{
				ID: tg.ID, Username: tg.Username, FirstName: tg.FirstName, LastName: tg.LastName, LanguageCode: tg.LanguageCode,
			})
			if err != nil {
				return err
			}
			u, err := getUser(ctx, tx, id)
			if err != nil {
				return err
			}
			if err := s.afterLogin(ctx, tx, id, s.isAllowlistedAdmin(u)); err != nil {
				return err
			}
			sess, err = s.issue(ctx, tx, id, "", ua)
			if sess != nil {
				sess.IsNew = isNew
			}
			return err
		})
		if isUniqueViolation(err) && attempt == 0 {
			continue
		}
		if err != nil {
			return nil, err
		}
		break
	}
	return sess, nil
}

// afterLogin rejects banned accounts, records the visit and applies the admin allowlist.
func (s *Service) afterLogin(ctx context.Context, q db.Querier, id int64, allowlistedAdmin bool) error {
	var status, role string
	if err := q.QueryRow(ctx, `SELECT status, role FROM users WHERE id = $1`, id).Scan(&status, &role); err != nil {
		return err
	}
	if status == "banned" {
		return httpx.NewError(http.StatusForbidden, "banned", "this account is banned")
	}
	if allowlistedAdmin && role != auth.RoleAdmin {
		if err := setRole(ctx, q, id, auth.RoleAdmin); err != nil {
			return err
		}
	}
	return touch(ctx, q, id)
}

// --- Phone OTP -------------------------------------------------------------------------------

// staffCodesOnly is true when the bot delivers codes. Then a phone code signs in staff and nobody else:
// players use Telegram's own sign-in, and a phone number only ever comes from the bot.
func (s *Service) staffCodesOnly() bool { return s.cfg.LoginCodes == config.LoginCodesTelegram }

// isAllowlistedAdmin is true for the accounts named in ADMIN_TELEGRAM_IDS or ADMIN_PHONES.
func (s *Service) isAllowlistedAdmin(u *User) bool {
	return u.Telegram != nil && s.cfg.AdminTelegramIDs[u.Telegram.ID] || u.Phone != nil && s.isAdminPhone(*u.Phone)
}

// canReceiveCode is true for active staff the bot can write to.
func (s *Service) canReceiveCode(u *User) bool {
	return u.Status == "active" && u.Telegram != nil && (u.Role != auth.RolePlayer || s.isAllowlistedAdmin(u))
}

// RequestOTP sends a code to the phone. Limits: 1 a minute and 5 an hour per phone, 20 an hour per IP.
// When only staff get codes, any other phone is treated the same (same answer, same limits) except that
// nothing is sent, so a caller can't learn which numbers have an account.
func (s *Service) RequestOTP(ctx context.Context, rawPhone, purpose, ip string) error {
	phone, ok := auth.NormalizePhone(rawPhone)
	if !ok {
		return errBadPhone
	}
	code := auth.NewOTPCode()
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		// One request at a time per phone, so requests sent together can't all pass the limit.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('otp:' || $1))`, phone); err != nil {
			return err
		}
		var lastMinute, lastHour, ipHour int
		err := tx.QueryRow(ctx, `
			SELECT
				count(*) FILTER (WHERE phone = $1 AND created_at > now() - interval '1 minute'),
				count(*) FILTER (WHERE phone = $1 AND created_at > now() - interval '1 hour'),
				count(*) FILTER (WHERE ip = $2 AND created_at > now() - interval '1 hour')
			FROM otp_codes
			WHERE (phone = $1 OR ip = $2) AND created_at > now() - interval '1 hour'`, phone, ip).
			Scan(&lastMinute, &lastHour, &ipHour)
		if err != nil {
			return err
		}
		if lastMinute > 0 {
			return httpx.TooMany("wait a minute before asking for another code")
		}
		if lastHour >= 5 || ipHour >= 20 {
			return httpx.TooMany("too many codes requested, try again later")
		}

		// Only the newest code works: asking again expires the earlier ones.
		if _, err := tx.Exec(ctx, `UPDATE otp_codes SET expires_at = now()
			WHERE phone = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > now()`, phone, purpose); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO otp_codes (phone, purpose, code_hash, ip, expires_at)
			VALUES ($1, $2, $3, $4, now() + $5::interval)`,
			phone, purpose, auth.HashOTP(s.cfg.JWTSecret, phone, code), ip, fmt.Sprintf("%d seconds", int(auth.OTPTTL.Seconds())))
		return err
	})
	if err != nil {
		return err
	}

	if !s.staffCodesOnly() {
		return s.codes.SendCode(ctx, phone, 0, code)
	}
	u, err := getUserByPhone(ctx, s.pool, phone)
	if errors.Is(err, errNoUser) {
		return nil
	}
	if err != nil {
		return err
	}
	if !s.canReceiveCode(u) {
		return nil
	}
	return s.codes.SendCode(ctx, phone, u.Telegram.ID, code)
}

// consumeOTP checks the latest unused code for the phone. A wrong guess counts against the
// code even though the call fails, so it is committed on its own.
func (s *Service) consumeOTP(ctx context.Context, phone, purpose, code string) error {
	code = strings.TrimSpace(code)
	if len(code) != auth.OTPLength {
		return errOTPInvalid
	}
	var result error
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		var id int64
		var hash []byte
		var attempts int
		err := tx.QueryRow(ctx, `
			SELECT id, code_hash, attempts FROM otp_codes
			WHERE phone = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > now()
			ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, phone, purpose).Scan(&id, &hash, &attempts)
		if errors.Is(err, pgx.ErrNoRows) {
			result = errOTPInvalid
			return nil
		}
		if err != nil {
			return err
		}
		if attempts >= auth.OTPMaxAttempts {
			result = httpx.TooMany("too many wrong codes, ask for a new one")
			return nil
		}
		if !auth.OTPMatches(s.cfg.JWTSecret, phone, code, hash) {
			result = errOTPInvalid
			_, err = tx.Exec(ctx, `UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1`, id)
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE otp_codes SET consumed_at = now() WHERE id = $1`, id)
		return err
	})
	if err != nil {
		return err
	}
	return result
}

func (s *Service) LoginPhone(ctx context.Context, rawPhone, code, ua string) (*Session, error) {
	phone, ok := auth.NormalizePhone(rawPhone)
	if !ok {
		return nil, errBadPhone
	}
	if err := s.consumeOTP(ctx, phone, "login", code); err != nil {
		return nil, err
	}
	var sess *Session
	for attempt := 0; attempt < 2; attempt++ {
		err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
			isNew := false
			id, err := userIDByPhone(ctx, tx, phone)
			if errors.Is(err, errNoUser) {
				if s.staffCodesOnly() {
					return errOTPInvalid
				}
				id, err = insertUser(ctx, tx, "", "en", &phone)
				isNew = true
			}
			if err != nil {
				return err
			}
			u, err := getUser(ctx, tx, id)
			if err != nil {
				return err
			}
			// Checked again: the code of a phone that is not staff's was never sent, only stored.
			if s.staffCodesOnly() && !s.canReceiveCode(u) {
				return errOTPInvalid
			}
			if err := s.afterLogin(ctx, tx, id, s.isAllowlistedAdmin(u)); err != nil {
				return err
			}
			sess, err = s.issue(ctx, tx, id, "", ua)
			if sess != nil {
				sess.IsNew = isNew
			}
			return err
		})
		if isUniqueViolation(err) && attempt == 0 {
			continue
		}
		if err != nil {
			return nil, err
		}
		break
	}
	return sess, nil
}

func (s *Service) isAdminPhone(phone string) bool {
	for p := range s.cfg.AdminPhones {
		if n, ok := auth.NormalizePhone(p); ok && n == phone {
			return true
		}
	}
	return false
}

// --- Sessions --------------------------------------------------------------------------------

// Refresh swaps a refresh token for a new pair. Presenting a token that was already swapped
// means it leaked or was replayed, so every token in its family is revoked.
func (s *Service) Refresh(ctx context.Context, token, ua string) (*Session, error) {
	var sess *Session
	var result error
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		var id, userID int64
		var family string
		var expires time.Time
		var revoked *time.Time
		err := tx.QueryRow(ctx, `SELECT id, user_id, family_id::text, expires_at, revoked_at
			FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`, auth.HashToken(token)).
			Scan(&id, &userID, &family, &expires, &revoked)
		if errors.Is(err, pgx.ErrNoRows) {
			result = errTokenInvalid
			return nil
		}
		if err != nil {
			return err
		}
		if revoked != nil {
			result = errTokenInvalid
			_, err = tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now()
				WHERE family_id = $1 AND revoked_at IS NULL`, family)
			return err
		}
		if !expires.After(s.now()) {
			result = errTokenInvalid
			return nil
		}
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM users WHERE id = $1`, userID).Scan(&status); err != nil {
			return err
		}
		if status != "active" {
			result = errTokenInvalid
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		if err := touch(ctx, tx, userID); err != nil {
			return err
		}
		sess, err = s.issue(ctx, tx, userID, family, ua)
		return err
	})
	if err != nil {
		return nil, err
	}
	if result != nil {
		return nil, result
	}
	return sess, nil
}

// Logout revokes the token's whole family (this device's session). Unknown tokens are ignored.
func (s *Service) Logout(ctx context.Context, token string) error {
	_, err := s.pool.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now()
		WHERE revoked_at IS NULL AND family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)`,
		auth.HashToken(token))
	return err
}

// --- Profile ---------------------------------------------------------------------------------

func (s *Service) Get(ctx context.Context, id int64) (*User, error) {
	u, err := getUser(ctx, s.pool, id)
	if errors.Is(err, errNoUser) {
		return nil, httpx.NotFound("user not found")
	}
	return u, err
}

// Lookup is the auth middleware's view of a user.
func (s *Service) Lookup(ctx context.Context, id int64) (role, status string, err error) {
	err = s.pool.QueryRow(ctx, `SELECT role, status FROM users WHERE id = $1`, id).Scan(&role, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "deleted", nil
	}
	return role, status, err
}

type ProfilePatch struct {
	DisplayName *string `json:"displayName"`
	Lang        *string `json:"lang"`
	TZOffset    *int    `json:"tzOffset"`
	Adult       *bool   `json:"adult"`
}

func (s *Service) UpdateProfile(ctx context.Context, id int64, p ProfilePatch) (*User, error) {
	if p.DisplayName != nil {
		name := strings.Join(strings.Fields(*p.DisplayName), " ")
		if n := len([]rune(name)); n < 1 || n > 40 {
			return nil, httpx.BadRequest("name_invalid", "name must be 1 to 40 characters")
		}
		p.DisplayName = &name
	}
	if p.Lang != nil && *p.Lang != "en" && *p.Lang != "am" {
		return nil, httpx.BadRequest("lang_invalid", `lang must be "en" or "am"`)
	}
	if p.TZOffset != nil && (*p.TZOffset < -720 || *p.TZOffset > 840) {
		return nil, httpx.BadRequest("tz_invalid", "tzOffset must be minutes east of UTC, -720 to 840")
	}
	_, err := s.pool.Exec(ctx, `UPDATE users SET
			display_name = COALESCE($2, display_name),
			lang = COALESCE($3, lang),
			tz_offset = COALESCE($4, tz_offset),
			adult = COALESCE($5, adult)
		WHERE id = $1`, id, p.DisplayName, p.Lang, p.TZOffset, p.Adult)
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Delete closes the account: personal data is cleared, sign-ins are detached and every session ends.
// Past daily attempts stay, no longer tied to a name or phone.
func (s *Service) Delete(ctx context.Context, id int64) error {
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE users SET status = 'deleted', deleted_at = now(),
			display_name = '', phone = NULL, phone_verified_at = NULL WHERE id = $1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM identities WHERE user_id = $1`, id); err != nil {
			return err
		}
		if err := deleteLogin(ctx, tx, id); err != nil {
			return err
		}
		return revokeAllTokens(ctx, tx, id)
	})
}

// --- Linking a phone -------------------------------------------------------------------------

func (s *Service) RequestLinkOTP(ctx context.Context, userID int64, rawPhone, ip string) error {
	if s.staffCodesOnly() {
		return errPhoneCodesOff
	}
	phone, ok := auth.NormalizePhone(rawPhone)
	if !ok {
		return errBadPhone
	}
	u, err := s.Get(ctx, userID)
	if err != nil {
		return err
	}
	if u.Phone != nil && *u.Phone == phone {
		return httpx.Conflict("phone_already_linked", "this number is already on your account")
	}
	if phoneLocked(u, phone) {
		return errPhoneLocked
	}
	return s.RequestOTP(ctx, phone, "link", ip)
}

// LinkPhone verifies the code and puts the phone on the caller's account. If another account already
// owns the phone and has no Telegram sign-in, the caller's Telegram sign-in moves onto that account
// (the phone account wins), and the caller gets a session for it.
func (s *Service) LinkPhone(ctx context.Context, userID int64, rawPhone, code, ua string) (*Session, error) {
	if s.staffCodesOnly() {
		return nil, errPhoneCodesOff
	}
	phone, ok := auth.NormalizePhone(rawPhone)
	if !ok {
		return nil, errBadPhone
	}
	if err := s.consumeOTP(ctx, phone, "link", code); err != nil {
		return nil, err
	}
	var sess *Session
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		id, outcome, err := s.attachPhone(ctx, tx, userID, phone)
		if err != nil {
			return err
		}
		sess, err = s.issue(ctx, tx, id, "", ua)
		if sess != nil {
			sess.Merged = outcome == LinkMerged
		}
		return err
	})
	switch {
	case isUniqueViolation(err): // someone else took the number between the look-up and the update
		return nil, errPhoneInUse
	case err != nil:
		return nil, err
	}
	return sess, nil
}

// What attaching a phone did.
const (
	LinkLinked  = "linked"
	LinkAlready = "already_linked"
	LinkMerged  = "merged"
)

// LinkTelegramContact puts a phone number that Telegram gave our bot on the account signed in with that
// Telegram id, with the same rules as LinkPhone. The caller must have checked that the contact is the
// sender's own. Players share it in the chat before they ever open the app, so this creates the account
// when there is none; a refused number creates nothing. A repeated contact changes nothing.
func (s *Service) LinkTelegramContact(ctx context.Context, tg TelegramPerson, rawPhone string) (string, error) {
	if tg.ID <= 0 {
		return "", httpx.BadRequest("telegram_id_invalid", "telegramId is required")
	}
	phone, ok := auth.NormalizePhone(rawPhone)
	if !ok {
		return "", errBadPhone
	}
	var outcome string
	// Look again once if the account changed meanwhile: a merge moved the sign-in, or the app created it.
	for attempt := 0; ; attempt++ {
		err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
			id, _, err := ensureTelegramUser(ctx, tx, tg)
			if err != nil {
				return err
			}
			_, outcome, err = s.attachPhone(ctx, tx, id, phone)
			return err
		})
		switch {
		case attempt == 0 && (errors.Is(err, errAccountClosed) || isUniqueViolation(err)):
			continue
		case isUniqueViolation(err):
			return "", errPhoneInUse
		case err != nil:
			return "", err
		}
		return outcome, nil
	}
}

// TelegramIDsWithPhone returns which of these Telegram ids have an account with a phone number.
func (s *Service) TelegramIDsWithPhone(ctx context.Context, ids []int64) ([]int64, error) {
	subjects := make([]string, len(ids))
	for i, id := range ids {
		subjects[i] = strconv.FormatInt(id, 10)
	}
	rows, err := s.pool.Query(ctx, `SELECT i.subject::bigint FROM identities i JOIN users u ON u.id = i.user_id
		WHERE i.provider = 'telegram' AND i.subject = ANY($1) AND u.phone IS NOT NULL`, subjects)
	if err != nil {
		return nil, err
	}
	found, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if found == nil {
		found = []int64{}
	}
	return found, err
}

// attachPhone puts a phone already proven to be the user's on their account, or merges them into the
// account that owns it. It returns the account they end up on. On an account with a Telegram sign-in the
// number is final: a different one is refused.
func (s *Service) attachPhone(ctx context.Context, tx pgx.Tx, userID int64, phone string) (int64, string, error) {
	ownerID, err := userIDByPhone(ctx, tx, phone)
	if errors.Is(err, errNoUser) {
		ownerID = 0
	} else if err != nil {
		return 0, "", err
	}

	// Lock both rows in id order so two merges can't deadlock.
	first, second := userID, ownerID
	if second != 0 && second < first {
		first, second = second, first
	}
	for _, id := range []int64{first, second} {
		if id != 0 {
			if err := lockUser(ctx, tx, id); err != nil {
				return 0, "", err
			}
		}
	}

	cur, err := getUser(ctx, tx, userID)
	if err != nil {
		return 0, "", err
	}
	switch cur.Status {
	case "active":
	case "banned":
		return 0, "", httpx.NewError(http.StatusForbidden, "banned", "this account is banned")
	default:
		return 0, "", errAccountClosed
	}
	if phoneLocked(cur, phone) {
		return 0, "", errPhoneLocked
	}

	if ownerID == 0 || ownerID == userID {
		outcome := LinkLinked
		if cur.Phone != nil && *cur.Phone == phone {
			outcome = LinkAlready
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1`,
			userID, phone); err != nil {
			return 0, "", err
		}
		if s.isAdminPhone(phone) {
			if err := setRole(ctx, tx, userID, auth.RoleAdmin); err != nil {
				return 0, "", err
			}
		}
		return userID, outcome, nil
	}

	owner, err := getUser(ctx, tx, ownerID)
	if err != nil {
		return 0, "", err
	}
	if owner.Telegram != nil || cur.Phone != nil || owner.Status != "active" || owner.Phone == nil || *owner.Phone != phone {
		return 0, "", errPhoneInUse
	}
	if err := mergeInto(ctx, tx, cur, owner); err != nil {
		return 0, "", err
	}
	return ownerID, LinkMerged, nil
}

// phoneLocked is true when u signs in with Telegram and already has a different number.
func phoneLocked(u *User, phone string) bool {
	return u.Telegram != nil && u.Phone != nil && *u.Phone != phone
}

// mergeInto moves src's sign-ins and play history onto dst and closes src.
func mergeInto(ctx context.Context, tx pgx.Tx, src, dst *User) error {
	two := []any{src.ID, dst.ID}
	steps := []struct {
		sql  string
		args []any
	}{
		{`UPDATE identities SET user_id = $2 WHERE user_id = $1`, two},
		// A portal login comes along unless dst has its own.
		{`UPDATE staff_logins SET user_id = $2 WHERE user_id = $1
			AND NOT EXISTS (SELECT 1 FROM staff_logins WHERE user_id = $2)`, two},
		{`DELETE FROM staff_logins WHERE user_id = $1`, []any{src.ID}},
		// Daily attempts move for days dst hasn't played; the rest stay with the closed account.
		{`UPDATE daily_attempts SET user_id = $2 WHERE user_id = $1
			AND day NOT IN (SELECT day FROM daily_attempts WHERE user_id = $2)`, two},
		{`UPDATE question_reports r SET user_id = $2 WHERE r.user_id = $1
			AND NOT (r.status = 'open' AND EXISTS (SELECT 1 FROM question_reports o
				WHERE o.user_id = $2 AND o.question_id = r.question_id AND o.status = 'open'))`, two},
		{`UPDATE users SET status = 'deleted', deleted_at = now(), display_name = '' WHERE id = $1`, []any{src.ID}},
		{`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, []any{src.ID}},
		// Keep the higher role and an 18+ answer from either account, and fill in a missing name.
		{`UPDATE users d SET
			role = CASE WHEN 'admin' IN (d.role, $2) THEN 'admin'
			            WHEN 'editor' IN (d.role, $2) THEN 'editor' ELSE 'player' END,
			display_name = CASE WHEN d.display_name = '' THEN $3 ELSE d.display_name END,
			adult = d.adult OR $4,
			last_seen_at = now()
		WHERE d.id = $1`, []any{dst.ID, src.Role, src.DisplayName, src.Adult}},
	}
	for i, st := range steps {
		if _, err := tx.Exec(ctx, st.sql, st.args...); err != nil {
			return fmt.Errorf("merge step %d: %w", i, err)
		}
	}
	return nil
}

// --- Admin -----------------------------------------------------------------------------------

func (s *Service) List(ctx context.Context, query string, page int) ([]*User, error) {
	if page < 1 {
		page = 1
	}
	const size = 50
	query = strings.TrimSpace(query)
	if phone, ok := auth.NormalizePhone(query); ok {
		query = phone
	}
	rows, err := s.pool.Query(ctx, `SELECT `+userCols+userFrom+`
		WHERE u.status <> 'deleted' AND (
			$1 = '' OR u.display_name ILIKE '%' || $1 || '%' OR u.phone LIKE '%' || $1 || '%'
			OR u.id::text = $1 OR i.subject = $1 OR i.profile->>'username' ILIKE $1 OR l.username ILIKE $1)
		ORDER BY u.id DESC LIMIT $2 OFFSET $3`, query, size, (page-1)*size)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*User{}
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

type AdminPatch struct {
	Role   *string `json:"role"`
	Status *string `json:"status"`
}

func (s *Service) AdminUpdate(ctx context.Context, actor auth.Principal, id int64, p AdminPatch) (*User, error) {
	if id == actor.UserID {
		return nil, httpx.BadRequest("self_edit", "you can't change your own role or status")
	}
	if p.Role != nil && *p.Role != auth.RolePlayer && *p.Role != auth.RoleEditor && *p.Role != auth.RoleAdmin {
		return nil, httpx.BadRequest("role_invalid", "role must be player, editor or admin")
	}
	if p.Status != nil && *p.Status != "active" && *p.Status != "banned" {
		return nil, httpx.BadRequest("status_invalid", "status must be active or banned")
	}
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE users SET role = COALESCE($2, role), status = COALESCE($3, status)
			WHERE id = $1 AND status <> 'deleted'`, id, p.Role, p.Status)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.NotFound("user not found")
		}
		if p.Role != nil && *p.Role == auth.RolePlayer {
			if err := deleteLogin(ctx, tx, id); err != nil {
				return err
			}
		}
		if p.Status != nil && *p.Status == "banned" {
			return revokeAllTokens(ctx, tx, id)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Promote sets a role from the command line (bootstrapping the first admin).
func (s *Service) Promote(ctx context.Context, id int64, role string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE users SET role = $2 WHERE id = $1 AND status <> 'deleted'`, id, role)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("no user with id %d", id)
	}
	if role == auth.RolePlayer {
		return deleteLogin(ctx, s.pool, id)
	}
	return nil
}

// --- helpers ---------------------------------------------------------------------------------

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func newUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }
