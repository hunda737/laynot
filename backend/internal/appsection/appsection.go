// Package appsection holds which parts of the app players see. An admin switches them in the portal, and the
// app reads them when it opens. It only hides things: the game rules and endpoints don't change.
package appsection

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

const settingHidden = "app_hidden_sections"

// playable are the sections with something to play. One of them always stays on.
var playable = []string{"daily", "categories", "games", "duels", "live", "street"}

// All is every section an admin can switch. The app and the portal know them by these ids.
var All = append(slices.Clone(playable), "leaderboard", "ads")

type Service struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

func NewService(pool *pgxpool.Pool) *Service { return &Service{pool: pool, now: time.Now} }

func (s *Service) SetClock(now func() time.Time) { s.now = now }

// Get says for each section whether players see it. The hidden ones are what is stored, so a section added
// in a later release starts out visible.
func (s *Service) Get(ctx context.Context) (map[string]bool, error) {
	var raw []byte
	err := s.pool.QueryRow(ctx, `SELECT value FROM settings WHERE key = $1`, settingHidden).Scan(&raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	var hidden []string
	_ = json.Unmarshal(raw, &hidden) // a bad or missing value hides nothing
	out := make(map[string]bool, len(All))
	for _, id := range All {
		out[id] = !slices.Contains(hidden, id)
	}
	return out, nil
}

// Set changes the sections named and leaves the others as they are.
func (s *Service) Set(ctx context.Context, actor int64, change map[string]bool) (map[string]bool, error) {
	next, err := s.Get(ctx)
	if err != nil {
		return nil, err
	}
	for id, on := range change {
		if _, ok := next[id]; !ok {
			return nil, httpx.BadRequest("section_unknown", "no such section: "+id)
		}
		next[id] = on
	}
	if !slices.ContainsFunc(playable, func(id string) bool { return next[id] }) {
		return nil, httpx.BadRequest("sections_empty", "players need at least one thing to play")
	}
	hidden := []string{}
	for _, id := range All {
		if !next[id] {
			hidden = append(hidden, id)
		}
	}
	b, _ := json.Marshal(hidden)
	_, err = s.pool.Exec(ctx, `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
		settingHidden, b, actor, s.now())
	return next, err
}

type body struct {
	Sections map[string]bool `json:"sections"`
}

// Mount adds GET /v1/sections, open to everyone because the app and the bot ask before anyone signs in, and
// PUT /v1/admin/sections for admins.
func (s *Service) Mount(mux *http.ServeMux, requireUser, requireAdmin func(http.Handler) http.Handler) {
	mux.Handle("GET /v1/sections", httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		v, err := s.Get(r.Context())
		if err != nil {
			return err
		}
		w.Header().Set("Cache-Control", "no-store")
		return httpx.OK(w, body{v})
	}))
	mux.Handle("PUT /v1/admin/sections", requireUser(requireAdmin(httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		var in body
		if err := httpx.Decode(r, &in); err != nil {
			return err
		}
		v, err := s.Set(r.Context(), auth.MustPrincipal(r.Context()).UserID, in.Sections)
		if err != nil {
			return err
		}
		return httpx.OK(w, body{v})
	}))))
}
