package question

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

// mountPools registers the staff routes for live question pools: editors and admins. Only an admin may reset one, which
// the service checks.
func (h *Handlers) mountPools(editor func(pattern string, fn httpx.HandlerFunc)) {
	editor("GET /v1/admin/live-pools", h.poolList)
	editor("POST /v1/admin/live-pools", h.poolCreate)
	editor("GET /v1/admin/live-pools/{id}", h.poolGet)
	editor("PATCH /v1/admin/live-pools/{id}", h.poolRename)
	editor("DELETE /v1/admin/live-pools/{id}", h.poolDelete)
	editor("POST /v1/admin/live-pools/{id}/activate", h.poolSwitch(true))
	editor("POST /v1/admin/live-pools/{id}/deactivate", h.poolSwitch(false))
	editor("POST /v1/admin/live-pools/{id}/reset", h.poolReset)
	editor("GET /v1/admin/live-pools/{id}/questions", h.poolQuestions)
	editor("POST /v1/admin/live-pools/{id}/questions", h.poolAdd)
	editor("POST /v1/admin/live-pools/{id}/questions/remove", h.poolRemove)
}

// MountBot registers the routes our Telegram bot reads, behind the secret it shares with the API.
func (h *Handlers) MountBot(mux *http.ServeMux, botSecret string) {
	bot := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
			if err := auth.CheckBotSecret(r, botSecret); err != nil {
				return err
			}
			return fn(w, r)
		}))
	}
	bot("GET /v1/internal/live-pools/questions", func(w http.ResponseWriter, r *http.Request) error {
		ids, err := h.svc.PooledIDs(r.Context())
		if err != nil {
			return err
		}
		return httpx.OK(w, map[string]any{"ids": ids})
	})
	// For the bot's reminders: who has a streak running, and who has already played today.
	bot("POST /v1/internal/telegram/streaks", func(w http.ResponseWriter, r *http.Request) error {
		var body struct {
			TelegramIDs []int64 `json:"telegramIds"`
		}
		if err := httpx.Decode(r, &body); err != nil {
			return err
		}
		if len(body.TelegramIDs) > 500 {
			return httpx.BadRequest("too_many", "at most 500 ids at a time")
		}
		players, err := h.svc.TelegramStreaks(r.Context(), body.TelegramIDs)
		if err != nil {
			return err
		}
		return httpx.OK(w, map[string]any{"players": players})
	})
	// The app's own weekly board, for /top and the channel's winners post.
	bot("GET /v1/internal/weekly/leaderboard", func(w http.ResponseWriter, r *http.Request) error {
		b, err := h.svc.WeeklyLeaderboard(r.Context(), 0, r.URL.Query().Get("week"))
		if err != nil {
			return err
		}
		return httpx.OK(w, b)
	})
}

func poolID(r *http.Request) (int64, error) { return httpx.PathInt64(r, "id", "pool") }

func (h *Handlers) poolList(w http.ResponseWriter, r *http.Request) error {
	pools, err := h.svc.Pools(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"pools": pools})
}

type poolBody struct {
	Name string `json:"name"`
}

func (h *Handlers) poolCreate(w http.ResponseWriter, r *http.Request) error {
	var body poolBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	p, err := h.svc.CreatePool(r.Context(), auth.MustPrincipal(r.Context()), body.Name)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, p)
	return nil
}

func (h *Handlers) poolGet(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	p, err := h.svc.Pool(r.Context(), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, p)
}

func (h *Handlers) poolRename(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	var body poolBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	p, err := h.svc.RenamePool(r.Context(), auth.MustPrincipal(r.Context()), id, body.Name)
	if err != nil {
		return err
	}
	return httpx.OK(w, p)
}

func (h *Handlers) poolDelete(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	if err := h.svc.DeletePool(r.Context(), id); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) poolSwitch(active bool) httpx.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := poolID(r)
		if err != nil {
			return err
		}
		p, err := h.svc.SetPoolActive(r.Context(), auth.MustPrincipal(r.Context()), id, active)
		if err != nil {
			return err
		}
		return httpx.OK(w, p)
	}
}

func (h *Handlers) poolReset(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	p, err := h.svc.ResetPool(r.Context(), auth.MustPrincipal(r.Context()), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, p)
}

func (h *Handlers) poolQuestions(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	if _, err := h.svc.Pool(r.Context(), id); err != nil {
		return err
	}
	q := r.URL.Query()
	page, _ := strconv.Atoi(q.Get("page"))
	list, total, err := h.svc.List(r.Context(), ListFilter{
		Status: q.Get("status"), Category: q.Get("category"), Difficulty: q.Get("difficulty"),
		Query: q.Get("q"), Page: page, Pool: id,
	})
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"questions": list, "total": total, "page": max(page, 1)})
}

type poolIDsBody struct {
	IDs    []string `json:"ids"`
	DryRun bool     `json:"dryRun"`
}

func (h *Handlers) poolAdd(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	var body poolIDsBody
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	out, err := h.svc.AddToPool(r.Context(), auth.MustPrincipal(r.Context()), id, body.IDs, body.DryRun)
	if err != nil {
		return err
	}
	return httpx.OK(w, out)
}

func (h *Handlers) poolRemove(w http.ResponseWriter, r *http.Request) error {
	id, err := poolID(r)
	if err != nil {
		return err
	}
	var body struct {
		IDs []string `json:"ids"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	out, err := h.svc.RemoveFromPool(r.Context(), id, body.IDs)
	if err != nil {
		return err
	}
	return httpx.OK(w, out)
}
