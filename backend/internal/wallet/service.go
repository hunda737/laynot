package wallet

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

type Service struct {
	pool  *pgxpool.Pool
	tz    *time.Location
	now   func() time.Time
	every time.Duration
	// Set from the AD_REWARDS setting before the server starts.
	adsOff bool
}

// DisableAdRewards refuses every reward that depends on a watched ad.
func (s *Service) DisableAdRewards() { s.adsOff = true }

// AdsAllowed is the refusal for an ad reward while they are off, else nil.
func (s *Service) AdsAllowed() error {
	if s.adsOff {
		return httpx.NewError(http.StatusForbidden, "ad_rewards_off", "reward ads are not available yet")
	}
	return nil
}

func NewService(pool *pgxpool.Pool, tz *time.Location) *Service {
	return &Service{pool: pool, tz: tz, now: time.Now, every: RefillEvery}
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// Today is the wallet's day (ad caps and the daily refill reset at local midnight).
func (s *Service) Today() string { return s.now().In(s.tz).Format(time.DateOnly) }

// Lock is Lock for callers that have a Service: it fills in the clock, refill rate and day.
func (s *Service) Lock(ctx context.Context, tx pgx.Tx, userID int64) (*Wallet, error) {
	return Lock(ctx, tx, userID, s.now(), s.every, s.Today())
}

func (s *Service) Get(ctx context.Context, userID int64) (*View, error) {
	var v View
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		if err := w.Save(ctx, tx); err != nil {
			return err
		}
		v = w.View(s.now())
		return nil
	})
	return &v, err
}

// AdReward gives one life for a watched rewarded ad. The app reports the ad; until an ad network can
// confirm it server-side, the daily cap is the protection.
func (s *Service) AdReward(ctx context.Context, userID int64, requestID string) (*View, error) {
	if requestID == "" || len(requestID) > 64 {
		return nil, httpx.BadRequest("request_id_invalid", "requestId is required (up to 64 characters)")
	}
	if err := s.AdsAllowed(); err != nil {
		return nil, err
	}
	var v View
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		now := s.now()
		if w.Lives.Lives >= MaxLives {
			return httpx.Conflict("lives_full", "your lives are already full")
		}
		if w.AdsUsed >= AdDailyCap {
			return httpx.NewError(http.StatusTooManyRequests, "ad_cap", "no more rewarded ads today")
		}
		if ok, err := Record(ctx, tx, userID, "ad_life", 0, 1, "", requestID); err != nil {
			return err
		} else if ok {
			w.GainLife(now)
			w.AdsUsed++
		}
		if err := w.Save(ctx, tx); err != nil {
			return err
		}
		v = w.View(now)
		return nil
	})
	return &v, err
}

// SponsoredRefill fills the hearts once a day.
func (s *Service) SponsoredRefill(ctx context.Context, userID int64) (*View, error) {
	var v View
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		today := s.Today()
		if w.SponsoredDay != nil && *w.SponsoredDay == today {
			return httpx.Conflict("already_claimed", "today's refill was already claimed")
		}
		if w.Lives.Lives >= MaxLives {
			return httpx.Conflict("lives_full", "your lives are already full")
		}
		if _, err := Record(ctx, tx, userID, "sponsored_refill", 0, MaxLives-w.Lives.Lives, "", ""); err != nil {
			return err
		}
		w.Lives = Lives{MaxLives, s.now()}
		w.SponsoredDay = &today
		if err := w.Save(ctx, tx); err != nil {
			return err
		}
		v = w.View(s.now())
		return nil
	})
	return &v, err
}
