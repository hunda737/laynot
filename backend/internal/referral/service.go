package referral

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/wallet"
)

var codeRE = regexp.MustCompile(`^[0-9a-z]{6,12}$`)

// qualifiesSQL is true for a user u who has signed up (a verified phone) and finished a Daily Challenge
// that was not flagged as automated. The server works this out itself; the app never claims it.
const qualifiesSQL = `(u.status = 'active' AND u.phone_verified_at IS NOT NULL AND EXISTS (
	SELECT 1 FROM daily_attempts a WHERE a.user_id = u.id AND a.finished_at IS NOT NULL AND NOT a.flagged))`

type Service struct {
	pool   *pgxpool.Pool
	wallet *wallet.Service
	tz     *time.Location
	now    func() time.Time
}

func NewService(pool *pgxpool.Pool, w *wallet.Service, tz *time.Location) *Service {
	return &Service{pool: pool, wallet: w, tz: tz, now: time.Now}
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }

func lock(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, lockKey)
	return err
}

// --- Codes -----------------------------------------------------------------------------------

const base36 = "0123456789abcdefghijklmnopqrstuvwxyz"

func newCode() (string, error) {
	b := make([]byte, codeLength)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = base36[int(b[i])%len(base36)]
	}
	return string(b), nil
}

// EnsureCode returns the player's code, making one on first use. It is also their friend code.
func EnsureCode(ctx context.Context, q db.Querier, userID int64) (string, error) {
	for range 5 {
		var code string
		err := q.QueryRow(ctx, `SELECT code FROM referral_codes WHERE user_id = $1`, userID).Scan(&code)
		if err == nil {
			return code, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		c, err := newCode()
		if err != nil {
			return "", err
		}
		// A clash on the user (a concurrent first call) or on the code (a rare collision) is ignored; the
		// next pass reads what is there or tries a new code.
		if _, err := q.Exec(ctx, `INSERT INTO referral_codes (user_id, code) VALUES ($1, $2) ON CONFLICT DO NOTHING`, userID, c); err != nil {
			return "", err
		}
	}
	return "", errors.New("could not make a referral code")
}

// OwnerOf is the active player who holds the code.
func OwnerOf(ctx context.Context, q db.Querier, code string) (int64, bool, error) {
	var id int64
	err := q.QueryRow(ctx, `SELECT c.user_id FROM referral_codes c JOIN users u ON u.id = c.user_id
		WHERE c.code = $1 AND u.status = 'active'`, code).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	return id, err == nil, err
}

// --- Settings --------------------------------------------------------------------------------

func validConfig(c Config) bool {
	in := func(n, max int) bool { return n >= 0 && n <= max }
	return in(c.ReferrerCoin, limits.MaxCoins) && in(c.RefereeCoin, limits.MaxCoins) &&
		in(c.DailyCap, limits.MaxDailyCap) && in(c.LifetimeCap, limits.MaxLifetimeCap)
}

// config reads the saved settings. A missing or bad row means the defaults, so a bad value never breaks play.
func config(ctx context.Context, q db.Querier) (Config, error) {
	var raw []byte
	err := q.QueryRow(ctx, `SELECT value FROM settings WHERE key = $1`, settingsKey).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultConfig, nil
	}
	if err != nil {
		return Config{}, err
	}
	c := DefaultConfig
	if json.Unmarshal(raw, &c) != nil || !validConfig(c) {
		return DefaultConfig, nil
	}
	return c, nil
}

func (s *Service) Config(ctx context.Context) (Config, error) { return config(ctx, s.pool) }

func (s *Service) Settings(ctx context.Context) (*Settings, error) {
	c, err := config(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	return &Settings{Config: c, Limits: limits}, nil
}

// UpdateSettings is admin only. It applies to rewards from now on; coins already paid are unchanged.
func (s *Service) UpdateSettings(ctx context.Context, actor auth.Principal, c Config) (*Settings, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can change referral settings")
	}
	if !validConfig(c) {
		return nil, httpx.BadRequest("referral_invalid", fmt.Sprintf(
			"coins must be 0 to %d, the daily cap 0 to %d and the lifetime cap 0 to %d", limits.MaxCoins, limits.MaxDailyCap, limits.MaxLifetimeCap))
	}
	if _, err := s.pool.Exec(ctx, `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = $4`,
		settingsKey, rawJSON(c), actor.UserID, s.now()); err != nil {
		return nil, err
	}
	return &Settings{Config: c, Limits: limits}, nil
}

// --- Audit -----------------------------------------------------------------------------------

func (s *Service) record(ctx context.Context, q db.Querier, referralID int64, action string, actor *int64, note string, data any) error {
	if data == nil {
		data = map[string]any{}
	}
	_, err := q.Exec(ctx, `INSERT INTO referral_events (referral_id, action, actor_id, note, data, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, referralID, action, actor, note, rawJSON(data), s.now())
	return err
}

// --- Claim -----------------------------------------------------------------------------------

func refuse(reason, msg string) error { return httpx.Conflict(reason, msg) }

// Claim attaches an inviter's code to a new player. Refusals are 409s whose code is the reason.
func (s *Service) Claim(ctx context.Context, refereeID int64, code string) error {
	cfg, err := s.Config(ctx)
	if err != nil {
		return err
	}
	if !cfg.Enabled {
		return refuse(ReasonDisabled, "referrals are switched off right now")
	}
	code = strings.ToLower(strings.TrimSpace(code))
	if !codeRE.MatchString(code) {
		return refuse(ReasonUnknownCode, "that code doesn't exist")
	}
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		own, err := EnsureCode(ctx, tx, refereeID)
		if err != nil {
			return err
		}
		if code == own {
			return refuse(ReasonSelf, "that is your own code")
		}
		referrerID, ok, err := OwnerOf(ctx, tx, code)
		if err != nil {
			return err
		}
		if !ok {
			return refuse(ReasonUnknownCode, "that code doesn't exist")
		}
		var already bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM referrals WHERE referee_id = $1)`, refereeID).Scan(&already); err != nil {
			return err
		}
		if already {
			return refuse(ReasonAlready, "you have already used an invite code")
		}
		var played bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM daily_attempts WHERE user_id = $1 AND finished_at IS NOT NULL)`, refereeID).Scan(&played); err != nil {
			return err
		}
		if played {
			return refuse(ReasonNotNew, "invite codes are for new players")
		}
		var rewarded int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM referrals WHERE referrer_id = $1 AND status = 'rewarded'`, referrerID).Scan(&rewarded); err != nil {
			return err
		}
		if rewarded >= cfg.LifetimeCap {
			return refuse(ReasonCapped, "this inviter has reached the limit for referral rewards")
		}

		now := s.now()
		var burst int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM referrals WHERE referrer_id = $1 AND created_at > $2`,
			referrerID, now.Add(-burstWindow)).Scan(&burst); err != nil {
			return err
		}
		flagged, reason := burst+1 >= burstLimit, ""
		if flagged {
			reason = fmt.Sprintf("%d invites from one inviter within an hour", burst+1)
		}
		var id int64
		if err := tx.QueryRow(ctx, `INSERT INTO referrals (referrer_id, referee_id, flagged, flag_reason, created_at)
			VALUES ($1, $2, $3, $4, $5) RETURNING id`, referrerID, refereeID, flagged, reason, now).Scan(&id); err != nil {
			return err
		}
		return s.record(ctx, tx, id, actClaimed, nil, "", map[string]any{"code": code, "flagged": flagged})
	})
}

// --- Qualifying and paying -------------------------------------------------------------------

type pending struct {
	id, referrerID, refereeID int64
	status                    string
	refereePaid               bool
}

func (s *Service) dayStart() time.Time {
	n := s.now().In(s.tz)
	return time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, s.tz)
}

// markQualified moves a pending referral to qualified when the friend has earned it. It pays nobody.
// The caller holds the lock.
func (s *Service) markQualified(ctx context.Context, tx pgx.Tx, p *pending) (bool, error) {
	if p.status != StatusPending {
		return p.status == StatusQualified || p.status == StatusRewarded, nil
	}
	var ok bool
	if err := tx.QueryRow(ctx, `SELECT `+qualifiesSQL+` FROM users u WHERE u.id = $1`, p.refereeID).Scan(&ok); err != nil || !ok {
		return false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE referrals SET status = 'qualified', qualified_at = $2 WHERE id = $1`, p.id, s.now()); err != nil {
		return false, err
	}
	p.status = StatusQualified
	return true, s.record(ctx, tx, p.id, actQualified, nil, "", nil)
}

// payReferee gives the friend their coins, once. The caller holds the lock.
func (s *Service) payReferee(ctx context.Context, tx pgx.Tx, cfg Config, p *pending) (int, error) {
	if !cfg.Enabled || p.refereePaid || p.status == StatusRevoked || p.status == StatusPending {
		return 0, nil
	}
	paid := 0
	if cfg.RefereeCoin > 0 {
		w, err := s.wallet.Lock(ctx, tx, p.refereeID)
		if err != nil {
			return 0, err
		}
		ok, err := wallet.Record(ctx, tx, p.refereeID, kindReferee, cfg.RefereeCoin, 0, "referral", "referral:"+strconv.FormatInt(p.refereeID, 10))
		if err != nil {
			return 0, err
		}
		if ok {
			w.Coins += cfg.RefereeCoin
			paid = cfg.RefereeCoin
		}
		if err := w.Save(ctx, tx); err != nil {
			return 0, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE referrals SET referee_paid_at = $2 WHERE id = $1`, p.id, s.now()); err != nil {
		return 0, err
	}
	p.refereePaid = true
	return paid, s.record(ctx, tx, p.id, actRefereePay, nil, "", map[string]any{"coins": paid})
}

// settleReferrer pays the inviter for qualified friends while the caps allow. Past a cap a friend stays
// qualified and is paid when room opens (the next day, or a higher cap). The caller holds the lock.
func (s *Service) settleReferrer(ctx context.Context, tx pgx.Tx, cfg Config, referrerID int64) error {
	if !cfg.Enabled {
		return nil
	}
	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM users WHERE id = $1`, referrerID).Scan(&status); err != nil || status != "active" {
		return err
	}
	var total, today int
	if err := tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE rewarded_at >= $2) FROM referrals
		WHERE referrer_id = $1 AND status = 'rewarded'`, referrerID, s.dayStart()).Scan(&total, &today); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `SELECT id, referee_id FROM referrals WHERE referrer_id = $1 AND status = 'qualified'
		ORDER BY qualified_at, id`, referrerID)
	if err != nil {
		return err
	}
	type due struct{ id, refereeID int64 }
	var queue []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.id, &d.refereeID); err != nil {
			rows.Close()
			return err
		}
		queue = append(queue, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, d := range queue {
		if total >= cfg.LifetimeCap || today >= cfg.DailyCap {
			break
		}
		w, err := s.wallet.Lock(ctx, tx, referrerID)
		if err != nil {
			return err
		}
		if cfg.ReferrerCoin > 0 {
			ok, err := wallet.Record(ctx, tx, referrerID, kindReferrer, cfg.ReferrerCoin, 0, "referral", "referral:"+strconv.FormatInt(d.refereeID, 10))
			if err != nil {
				return err
			}
			if ok {
				w.Coins += cfg.ReferrerCoin
			}
			if err := w.Save(ctx, tx); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE referrals SET status = 'rewarded', coins_paid = $2, rewarded_at = $3 WHERE id = $1`,
			d.id, cfg.ReferrerCoin, s.now()); err != nil {
			return err
		}
		if err := s.record(ctx, tx, d.id, actRewarded, nil, "", map[string]any{"coins": cfg.ReferrerCoin}); err != nil {
			return err
		}
		total++
		today++
	}
	return nil
}

func loadByReferee(ctx context.Context, tx pgx.Tx, refereeID int64) (*pending, error) {
	p := &pending{refereeID: refereeID}
	var paidAt *time.Time
	err := tx.QueryRow(ctx, `SELECT id, referrer_id, status, referee_paid_at FROM referrals WHERE referee_id = $1 FOR UPDATE`, refereeID).
		Scan(&p.id, &p.referrerID, &p.status, &paidAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	p.refereePaid = paidAt != nil
	return p, err
}

// evaluate does everything that can now be done for one invited friend: qualify them, pay them, pay their
// inviter. It returns the coins the friend received in this call. The caller holds the lock.
func (s *Service) evaluate(ctx context.Context, tx pgx.Tx, cfg Config, refereeID int64) (int, error) {
	p, err := loadByReferee(ctx, tx, refereeID)
	if err != nil || p == nil || p.status == StatusRevoked {
		return 0, err
	}
	if ok, err := s.markQualified(ctx, tx, p); err != nil || !ok {
		return 0, err
	}
	coins, err := s.payReferee(ctx, tx, cfg, p)
	if err != nil {
		return 0, err
	}
	return coins, s.settleReferrer(ctx, tx, cfg, p.referrerID)
}

// ReportQualified is the app's hint that it may have qualified. The server re-checks, and returns the coins
// the player earned as the friend in this call (0 when nothing is new).
func (s *Service) ReportQualified(ctx context.Context, userID int64) (int, error) {
	var coins int
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		cfg, err := config(ctx, tx)
		if err != nil {
			return err
		}
		coins, err = s.evaluate(ctx, tx, cfg, userID)
		return err
	})
	return coins, err
}

// Sweep qualifies and pays every friend who has earned it, and pays inviters whose cap has opened. It is
// idempotent and safe to run often.
func (s *Service) Sweep(ctx context.Context) error {
	rows, err := s.pool.Query(ctx, `SELECT r.referee_id FROM referrals r JOIN users u ON u.id = r.referee_id
		WHERE r.status IN ('pending', 'qualified') AND `+qualifiesSQL+` ORDER BY r.id`)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := s.ReportQualified(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// --- The player's summary --------------------------------------------------------------------

// Me is the player's code, their invitees and what is left under the caps.
func (s *Service) Me(ctx context.Context, userID int64) (*Summary, error) {
	// Friends who qualified since the last look are noticed now, and an inviter who was held back by a cap
	// is paid when room opens. Skip the lock when nothing is waiting.
	var waiting bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM referrals WHERE referrer_id = $1 AND status IN ('pending', 'qualified'))`, userID).Scan(&waiting); err != nil {
		return nil, err
	}
	if waiting {
		err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
			if err := lock(ctx, tx); err != nil {
				return err
			}
			cfg, err := config(ctx, tx)
			if err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `SELECT referee_id FROM referrals WHERE referrer_id = $1 AND status = 'pending'`, userID)
			if err != nil {
				return err
			}
			var ids []int64
			for rows.Next() {
				var id int64
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					return err
				}
				ids = append(ids, id)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
			for _, id := range ids {
				p, err := loadByReferee(ctx, tx, id)
				if err != nil || p == nil {
					return err
				}
				if _, err := s.markQualified(ctx, tx, p); err != nil {
					return err
				}
			}
			return s.settleReferrer(ctx, tx, cfg, userID)
		})
		if err != nil {
			return nil, err
		}
	}
	return s.summary(ctx, userID)
}

func (s *Service) summary(ctx context.Context, userID int64) (*Summary, error) {
	cfg, err := config(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	code, err := EnsureCode(ctx, s.pool, userID)
	if err != nil {
		return nil, err
	}
	out := &Summary{Code: code, Invitees: []Invitee{}}
	rows, err := s.pool.Query(ctx, `SELECT r.referee_id, u.display_name, r.status, r.created_at, r.qualified_at, r.rewarded_at, r.coins_paid
		FROM referrals r JOIN users u ON u.id = r.referee_id WHERE r.referrer_id = $1 ORDER BY r.created_at DESC, r.id DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	dayStart := s.dayStart()
	var rewarded, rewardedToday int
	for rows.Next() {
		var (
			id          int64
			name, st    string
			created     time.Time
			qualifiedAt *time.Time
			rewardedAt  *time.Time
			coins       int
		)
		if err := rows.Scan(&id, &name, &st, &created, &qualifiedAt, &rewardedAt, &coins); err != nil {
			return nil, err
		}
		if st == StatusRevoked { // the friend did qualify (or not); a revoke is staff's business, not the player's
			st = StatusPending
			if qualifiedAt != nil {
				st = StatusQualified
			}
		}
		inv := Invitee{ID: strconv.FormatInt(id, 10), Name: name, Status: st, JoinedAt: created.UnixMilli()}
		if st == StatusRewarded && rewardedAt != nil {
			ms := rewardedAt.UnixMilli()
			inv.RewardedAt = &ms
			rewarded++
			out.CoinsEarned += coins
			if !rewardedAt.Before(dayStart) {
				rewardedToday++
			}
		}
		if st == StatusQualified || st == StatusRewarded {
			out.Qualified++
		}
		out.Invitees = append(out.Invitees, inv)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out.Invited = len(out.Invitees)
	out.LeftTotal = max(0, cfg.LifetimeCap-rewarded)
	out.LeftToday = min(max(0, cfg.DailyCap-rewardedToday), out.LeftTotal)

	var by *string
	err = s.pool.QueryRow(ctx, `SELECT c.code FROM referrals r JOIN referral_codes c ON c.user_id = r.referrer_id WHERE r.referee_id = $1`, userID).Scan(&by)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	out.ReferredBy = by
	return out, nil
}

// --- Staff -----------------------------------------------------------------------------------

type ListQuery struct {
	Status  string
	Q       string
	Flagged bool
	Page    int
}

const adminSelect = `SELECT r.id, r.referrer_id, NULLIF(a.display_name, ''), r.referee_id, NULLIF(b.display_name, ''), r.status,
		r.flagged, NULLIF(r.flag_reason, ''), r.coins_paid, r.created_at, r.rewarded_at
	FROM referrals r JOIN users a ON a.id = r.referrer_id JOIN users b ON b.id = r.referee_id`

func scanAdmin(row pgx.Row) (AdminReferral, error) {
	var r AdminReferral
	err := row.Scan(&r.ID, &r.ReferrerID, &r.ReferrerName, &r.RefereeID, &r.RefereeName, &r.Status,
		&r.Flagged, &r.FlagReason, &r.CoinsPaid, &r.CreatedAt, &r.RewardedAt)
	return r, err
}

func (s *Service) get(ctx context.Context, q db.Querier, id int64) (*AdminReferral, error) {
	r, err := scanAdmin(q.QueryRow(ctx, adminSelect+` WHERE r.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, httpx.NotFound("referral not found")
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Service) List(ctx context.Context, in ListQuery) (*List, error) {
	where, args := []string{"TRUE"}, []any{}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, strings.ReplaceAll(cond, "?", "$"+strconv.Itoa(len(args))))
	}
	if in.Status != "" {
		add("r.status = ?", in.Status)
	}
	if in.Flagged {
		where = append(where, "r.flagged")
	}
	if q := strings.TrimSpace(in.Q); q != "" {
		if n, err := strconv.ParseInt(q, 10, 64); err == nil {
			add("(r.referrer_id = ? OR r.referee_id = ?)", n)
		} else {
			add("(position(lower(?) in lower(a.display_name)) > 0 OR position(lower(?) in lower(b.display_name)) > 0)", q)
		}
	}
	page := max(in.Page, 1)
	cond := strings.Join(where, " AND ")

	out := &List{Referrals: []AdminReferral{}, Page: page}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM referrals r JOIN users a ON a.id = r.referrer_id JOIN users b ON b.id = r.referee_id WHERE `+cond, args...).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, adminSelect+` WHERE `+cond+` ORDER BY r.created_at DESC, r.id DESC LIMIT `+strconv.Itoa(httpx.PageSize)+` OFFSET `+strconv.Itoa((page-1)*httpx.PageSize), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		r, err := scanAdmin(rows)
		if err != nil {
			return nil, err
		}
		out.Referrals = append(out.Referrals, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	err = s.pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE status IN ('qualified', 'rewarded')),
			count(*) FILTER (WHERE status = 'rewarded'), count(*) FILTER (WHERE flagged),
			COALESCE(sum(coins_paid) FILTER (WHERE status = 'rewarded'), 0)::int FROM referrals`).
		Scan(&out.Stats.Invited, &out.Stats.Qualified, &out.Stats.Rewarded, &out.Stats.Flagged, &out.Stats.CoinsPaid)
	return out, err
}

func cleanNote(note string) (string, error) {
	note = strings.TrimSpace(note)
	if note == "" || len([]rune(note)) > maxNote {
		return "", httpx.BadRequest("note_invalid", fmt.Sprintf("write a note of 1 to %d characters", maxNote))
	}
	return note, nil
}

// Revoke ends a referral and takes the inviter's coins back (as many as they still have). Admin only.
func (s *Service) Revoke(ctx context.Context, actor auth.Principal, id int64, note string) (*AdminReferral, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can revoke a referral")
	}
	note, err := cleanNote(note)
	if err != nil {
		return nil, err
	}
	var out *AdminReferral
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var status string
		var referrerID int64
		var paid int
		err := tx.QueryRow(ctx, `SELECT status, referrer_id, coins_paid FROM referrals WHERE id = $1 FOR UPDATE`, id).Scan(&status, &referrerID, &paid)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.NotFound("referral not found")
		}
		if err != nil {
			return err
		}
		if status == StatusRevoked {
			return httpx.Conflict("referral_settled", "this referral has already been revoked")
		}
		taken := 0
		if status == StatusRewarded && paid > 0 {
			w, err := s.wallet.Lock(ctx, tx, referrerID)
			if err != nil {
				return err
			}
			taken = min(paid, w.Coins) // coins can't go below zero
			if taken > 0 {
				ok, err := wallet.Record(ctx, tx, referrerID, kindRevoke, -taken, 0, "referral", "referral-revoke:"+strconv.FormatInt(id, 10))
				if err != nil {
					return err
				}
				if ok {
					w.Coins -= taken
				}
				if err := w.Save(ctx, tx); err != nil {
					return err
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE referrals SET status = 'revoked', revoked_at = $2, coins_paid = $3 WHERE id = $1`,
			id, s.now(), paid-taken); err != nil {
			return err
		}
		if err := s.record(ctx, tx, id, actRevoked, &actor.UserID, note, map[string]any{"paid": paid, "takenBack": taken}); err != nil {
			return err
		}
		out, err = s.get(ctx, tx, id)
		return err
	})
	return out, err
}

// Flag marks a referral for review, or clears the mark. It does not touch coins. Admin only.
func (s *Service) Flag(ctx context.Context, actor auth.Principal, id int64, flagged bool) (*AdminReferral, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can flag a referral")
	}
	var out *AdminReferral
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		reason, action := "", actUnflagged
		if flagged {
			reason, action = "Flagged by staff", actFlagged
		}
		tag, err := tx.Exec(ctx, `UPDATE referrals SET flagged = $2, flag_reason = $3 WHERE id = $1`, id, flagged, reason)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.NotFound("referral not found")
		}
		if err := s.record(ctx, tx, id, action, &actor.UserID, "", nil); err != nil {
			return err
		}
		out, err = s.get(ctx, tx, id)
		return err
	})
	return out, err
}

// ValidCode says whether text has the shape of a code. It does not say anyone holds it.
func ValidCode(code string) bool { return codeRE.MatchString(code) }

// CodesFor returns the code of each player, making any that are missing. Other packages show a player to
// another player by this code, never by user id.
func CodesFor(ctx context.Context, q db.Querier, ids []int64) (map[int64]string, error) {
	out := make(map[int64]string, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx, `SELECT user_id, code FROM referral_codes WHERE user_id = ANY($1::bigint[])`, ids)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var code string
		if err := rows.Scan(&id, &code); err != nil {
			rows.Close()
			return nil, err
		}
		out[id] = code
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := out[id]; ok {
			continue
		}
		c, err := EnsureCode(ctx, q, id)
		if err != nil {
			return nil, err
		}
		out[id] = c
	}
	return out, nil
}

// UserByCode is the player who holds the code, active or not (a removed member is still someone).
func UserByCode(ctx context.Context, q db.Querier, code string) (int64, bool, error) {
	var id int64
	err := q.QueryRow(ctx, `SELECT user_id FROM referral_codes WHERE code = $1`, code).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	return id, err == nil, err
}
