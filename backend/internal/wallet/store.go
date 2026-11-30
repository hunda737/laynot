package wallet

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/httpx"
)

// Wallet is one player's row, loaded under a lock. Change it with the methods, then Save it, all in
// the same transaction.
type Wallet struct {
	UserID       int64
	Lives        Lives
	Coins        int
	XPTotal      int
	AdsDay       *string
	AdsUsed      int
	SponsoredDay *string
	RunCategory  *string
	RunLength    int
	BonusPending int
	every        time.Duration
}

// View is what the API returns.
type View struct {
	Lives      int        `json:"lives"`
	MaxLives   int        `json:"maxLives"`
	NextLifeAt *time.Time `json:"nextLifeAt"`
	Coins      int        `json:"coins"`
	XP         int        `json:"xp"`
	AdsLeft    int        `json:"adsLeft"`
}

// Lock returns the player's wallet with its lives settled, creating it on first use. The row stays
// locked until the transaction ends.
func Lock(ctx context.Context, tx pgx.Tx, userID int64, now time.Time, every time.Duration, today string) (*Wallet, error) {
	if _, err := tx.Exec(ctx, `INSERT INTO wallets (user_id, lives, lives_anchor, coins) VALUES ($1, $2, $3, $4)
		ON CONFLICT (user_id) DO NOTHING`, userID, MaxLives, now, StartingCoins); err != nil {
		return nil, err
	}
	w := &Wallet{UserID: userID, every: every}
	if err := tx.QueryRow(ctx, `SELECT lives, lives_anchor, coins, xp_total, ads_day::text, ads_used,
			sponsored_day::text, run_category, run_length, bonus_pending
		FROM wallets WHERE user_id = $1 FOR UPDATE`, userID).
		Scan(&w.Lives.Lives, &w.Lives.Anchor, &w.Coins, &w.XPTotal, &w.AdsDay, &w.AdsUsed,
			&w.SponsoredDay, &w.RunCategory, &w.RunLength, &w.BonusPending); err != nil {
		return nil, err
	}
	w.Lives, _ = Settle(w.Lives, now, every)
	if w.AdsDay == nil || *w.AdsDay != today {
		w.AdsDay, w.AdsUsed = &today, 0
	}
	return w, nil
}

// Save writes the wallet back.
func (w *Wallet) Save(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `UPDATE wallets SET lives = $2, lives_anchor = $3, coins = $4, xp_total = $5,
			ads_day = $6::text::date, ads_used = $7, sponsored_day = $8::text::date, run_category = $9,
			run_length = $10, bonus_pending = $11
		WHERE user_id = $1`, w.UserID, w.Lives.Lives, w.Lives.Anchor, w.Coins, w.XPTotal, w.AdsDay, w.AdsUsed,
		w.SponsoredDay, w.RunCategory, w.RunLength, w.BonusPending)
	return err
}

func (w *Wallet) View(now time.Time) View {
	l, next := Settle(w.Lives, now, w.every)
	return View{Lives: l.Lives, MaxLives: MaxLives, NextLifeAt: next, Coins: w.Coins, XP: w.XPTotal,
		AdsLeft: max(0, AdDailyCap-w.AdsUsed)}
}

func (w *Wallet) LoseLife(now time.Time) { w.Lives = Lose(w.Lives, now, w.every) }
func (w *Wallet) GainLife(now time.Time) { w.Lives = Gain(w.Lives, now, w.every) }

// Record writes a ledger row. With a request id it returns false when that request was already
// recorded, so the caller must not apply the change a second time.
func Record(ctx context.Context, tx pgx.Tx, userID int64, kind string, dCoins, dLives int, ref, requestID string) (bool, error) {
	var rid *string
	if requestID != "" {
		rid = &requestID
	}
	tag, err := tx.Exec(ctx, `INSERT INTO wallet_ledger (user_id, kind, d_coins, d_lives, ref, request_id)
		VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, userID, kind, dCoins, dLives, ref, rid)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// Earn adds coins and logs them.
func (w *Wallet) Earn(ctx context.Context, tx pgx.Tx, kind string, coins int, ref string) error {
	if coins == 0 {
		return nil
	}
	w.Coins += coins
	_, err := Record(ctx, tx, w.UserID, kind, coins, 0, ref, "")
	return err
}

// ErrNotEnoughCoins is returned by Spend.
var ErrNotEnoughCoins = httpx.NewError(http.StatusPaymentRequired, "not_enough_coins", "not enough coins")

// Spend takes coins for something the player asked for. A repeated request id is not charged twice:
// applied is false and the wallet is unchanged.
func (w *Wallet) Spend(ctx context.Context, tx pgx.Tx, kind string, cost int, ref, requestID string) (applied bool, err error) {
	// A retry of a request that was already charged must not fail just because the first charge
	// left too little behind.
	if requestID != "" {
		var done bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM wallet_ledger WHERE user_id = $1 AND request_id = $2)`,
			w.UserID, requestID).Scan(&done); err != nil || done {
			return false, err
		}
	}
	if w.Coins < cost {
		return false, ErrNotEnoughCoins
	}
	ok, err := Record(ctx, tx, w.UserID, kind, -cost, 0, ref, requestID)
	if err != nil || !ok {
		return false, err
	}
	w.Coins -= cost
	return true, nil
}
