// Package server wires the services into one http.Handler.
package server

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/appsection"
	"laynot/backend/internal/auth"
	"laynot/backend/internal/broadcast"
	"laynot/backend/internal/client"
	"laynot/backend/internal/config"
	"laynot/backend/internal/dashboard"
	"laynot/backend/internal/duel"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/minigame"
	"laynot/backend/internal/picture"
	"laynot/backend/internal/play"
	"laynot/backend/internal/prize"
	"laynot/backend/internal/question"
	"laynot/backend/internal/referral"
	"laynot/backend/internal/room"
	"laynot/backend/internal/social"
	"laynot/backend/internal/staffalert"
	"laynot/backend/internal/user"
	"laynot/backend/internal/wallet"
)

type Deps struct {
	Users     *user.Service
	Questions *question.Service
	Wallet    *wallet.Service
	Play      *play.Service
	Games     *minigame.Service
	Prizes    *prize.Service
	Referrals *referral.Service
	Social    *social.Service
	Duels     *duel.Service
	Rooms     *room.Hub
	Alerts    *staffalert.Service
	Broadcast *broadcast.Service
	Dashboard *dashboard.Service
	Sections  *appsection.Service
	Tokens    *auth.Tokens
}

func NewDeps(pool *pgxpool.Pool, cfg *config.Config, codes auth.CodeSender) *Deps {
	tokens := auth.NewTokens(cfg.JWTSecret)
	w := wallet.NewService(pool, cfg.DailyTZ)
	if cfg.AdRewardsOff {
		w.DisableAdRewards()
	}
	q := question.NewService(pool, cfg.DailyTZ)
	var alerts staffalert.Sender = staffalert.LogSender{}
	if cfg.StaffAlerts == config.StaffAlertsTelegram {
		alerts = auth.NewTelegramSender(cfg.TelegramAPI, cfg.BotToken)
	}
	return &Deps{
		Users:     user.NewService(pool, cfg, tokens, codes),
		Questions: q,
		Wallet:    w,
		Play:      play.NewService(pool, w),
		Games:     minigame.NewService(pool, w, cfg.DailyTZ),
		Prizes:    prize.NewService(pool, q, cfg.DailyTZ),
		Referrals: referral.NewService(pool, w, cfg.DailyTZ),
		Social:    social.NewService(pool, q),
		Duels:     duel.NewService(pool, q, w),
		Rooms:     room.NewHub(room.NewDeps(pool, q, w)),
		Alerts:    staffalert.NewService(pool, q, alerts, cfg.AdminTelegramIDs, cfg.DailyTZ),
		Broadcast: broadcast.NewService(pool),
		Dashboard: dashboard.NewService(pool, cfg.DailyTZ),
		Sections:  appsection.NewService(pool),
		Tokens:    tokens,
	}
}

func New(pool *pgxpool.Pool, cfg *config.Config, d *Deps) http.Handler {
	mux := http.NewServeMux()

	requireUser := auth.RequireUser(d.Tokens, d.Users.Lookup)
	requireEditor := auth.RequireRole(auth.RoleEditor)
	requireAdmin := auth.RequireRole(auth.RoleAdmin)

	user.NewHandlers(d.Users, cfg.TrustProxy).Mount(mux, requireUser, requireAdmin)
	questions := question.NewHandlers(d.Questions)
	questions.Mount(mux, requireUser, requireEditor)
	questions.MountCategories(mux, requireUser, requireEditor, requireAdmin)
	questions.MountBot(mux, cfg.BotAPISecret)
	wallet.NewHandlers(d.Wallet).Mount(mux, requireUser)
	play.NewHandlers(d.Play).Mount(mux, requireUser, requireEditor)
	minigame.NewHandlers(d.Games).Mount(mux, requireUser)
	prize.NewHandlers(d.Prizes).Mount(mux, requireUser, requireEditor, requireAdmin)
	referral.NewHandlers(d.Referrals).Mount(mux, requireUser, requireEditor, requireAdmin)
	social.NewHandlers(d.Social).Mount(mux, requireUser, requireEditor, requireAdmin)
	duel.NewHandlers(d.Duels).Mount(mux, requireUser, requireEditor, requireAdmin)
	room.NewHandlers(d.Rooms, d.authenticate, cfg.CORSOrigins, pool, d.Questions, cfg.EventLink()).Mount(mux, requireUser, requireEditor, requireAdmin)

	broadcast.NewHandlers(d.Broadcast, cfg.BotAPISecret).Mount(mux, requireUser, requireAdmin)

	d.Dashboard.Mount(mux, requireUser, requireEditor)
	d.Sections.Mount(mux, requireUser, requireAdmin)
	picture.Mount(mux, pool, requireUser, requireEditor)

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

	// By default 20 requests a second with bursts of 40, for each signed-in player and for each address that
	// isn't signed in: generous for play, a wall for scripts. Players sharing an address get 10 times that.
	limits := httpx.NewLimits(cfg.RateLimit)
	return httpx.Chain(mux,
		httpx.Recover,
		httpx.Logging,
		httpx.CORS(cfg.CORSOrigins),
		httpx.RateLimit(limits, cfg.TrustProxy, d.Tokens.ParseAccess, func(r *http.Request) bool { return room.IsSocket(r) || picture.IsPublic(r) }),
		client.Middleware,
	)
}

// SetClock points every service at the same clock (tests only).
func (d *Deps) SetClock(now func() time.Time) {
	d.Users.SetClock(now)
	d.Questions.SetClock(now)
	d.Wallet.SetClock(now)
	d.Play.SetClock(now)
	d.Games.SetClock(now)
	d.Prizes.SetClock(now)
	d.Referrals.SetClock(now)
	d.Social.SetClock(now)
	d.Duels.SetClock(now)
	d.Rooms.SetClock(now)
	d.Alerts.SetClock(now)
	d.Broadcast.SetClock(now)
	d.Dashboard.SetClock(now)
	d.Sections.SetClock(now)
	d.Tokens.SetClock(now)
}

// authenticate checks the access token a live room socket sends as its first message: a valid token for an
// active account.
func (d *Deps) authenticate(ctx context.Context, token string) (int64, error) {
	id, err := d.Tokens.ParseAccess(token)
	if err != nil {
		return 0, err
	}
	_, status, err := d.Users.Lookup(ctx, id)
	if err != nil {
		return 0, err
	}
	if status != "active" {
		return 0, httpx.Unauthorized("account is not active")
	}
	return id, nil
}
