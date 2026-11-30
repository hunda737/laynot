// Package server wires the services into one http.Handler.
package server

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/config"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/play"
	"laynot/backend/internal/question"
	"laynot/backend/internal/user"
	"laynot/backend/internal/wallet"
)

type Deps struct {
	Users     *user.Service
	Questions *question.Service
	Wallet    *wallet.Service
	Play      *play.Service
	Tokens    *auth.Tokens
}

func NewDeps(pool *pgxpool.Pool, cfg *config.Config, sms auth.SMSSender) *Deps {
	tokens := auth.NewTokens(cfg.JWTSecret)
	w := wallet.NewService(pool, cfg.DailyTZ)
	return &Deps{
		Users:     user.NewService(pool, cfg, tokens, sms),
		Questions: question.NewService(pool, cfg.DailyTZ),
		Wallet:    w,
		Play:      play.NewService(pool, w),
		Tokens:    tokens,
	}
}

func New(pool *pgxpool.Pool, cfg *config.Config, d *Deps) http.Handler {
	mux := http.NewServeMux()

	requireUser := auth.RequireUser(d.Tokens, d.Users.Lookup)
	requireEditor := auth.RequireRole(auth.RoleEditor)
	requireAdmin := auth.RequireRole(auth.RoleAdmin)

	user.NewHandlers(d.Users, cfg.TrustProxy).Mount(mux, requireUser, requireAdmin)
	question.NewHandlers(d.Questions).Mount(mux, requireUser, requireEditor)
	wallet.NewHandlers(d.Wallet).Mount(mux, requireUser)
	play.NewHandlers(d.Play).Mount(mux, requireUser, requireEditor)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := pool.Ping(ctx); err != nil {
			http.Error(w, "db down", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok"))
	})
	mux.Handle("/", httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		return httpx.NotFound("no such endpoint")
	}))

	// Default 20 requests a second per IP with bursts of 40: generous for play, a wall for scripts.
	limiter := httpx.NewIPLimiter(cfg.RateLimit, int(cfg.RateLimit*2))
	return httpx.Chain(mux,
		httpx.Recover,
		httpx.Logging,
		httpx.CORS(cfg.CORSOrigins),
		httpx.RateLimit(limiter, cfg.TrustProxy),
	)
}

// SetClock points every service at the same clock (tests only).
func (d *Deps) SetClock(now func() time.Time) {
	d.Users.SetClock(now)
	d.Questions.SetClock(now)
	d.Wallet.SetClock(now)
	d.Play.SetClock(now)
	d.Tokens.SetClock(now)
}
