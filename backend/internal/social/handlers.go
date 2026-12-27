package social

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

// Mount registers the routes. Staff reads are open to editors; changes are admin only.
func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireEditor, requireAdmin func(http.Handler) http.Handler) {
	user := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(httpx.Handle(fn))) }
	editor := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(requireEditor(httpx.Handle(fn)))) }
	admin := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(requireAdmin(httpx.Handle(fn)))) }

	user("GET /v1/friends", h.friends)
	user("POST /v1/friends", h.addFriend)
	user("DELETE /v1/friends/{id}", h.removeFriend)

	user("GET /v1/leagues", h.leagues)
	user("POST /v1/leagues", h.create)
	user("POST /v1/leagues/join", h.join)
	user("GET /v1/leagues/{id}", h.get)
	user("POST /v1/leagues/{id}/leave", h.leave)
	user("DELETE /v1/leagues/{id}/members/{memberId}", h.removeMember)
	user("GET /v1/leagues/{id}/leaderboard", h.board)

	editor("GET /v1/admin/leagues", h.adminList)
	editor("GET /v1/admin/leagues/{id}", h.adminGet)
	admin("POST /v1/admin/leagues/{id}/members/{userId}/remove", h.adminRemove)
	admin("POST /v1/admin/leagues/{id}/close", h.adminClose)
}

func me(r *http.Request) int64 { return auth.MustPrincipal(r.Context()).UserID }

func (h *Handlers) friends(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Friends(r.Context(), me(r))
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) addFriend(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	f, err := h.svc.AddFriend(r.Context(), me(r), body.Code)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true, "friend": f})
	return nil
}

func (h *Handlers) removeFriend(w http.ResponseWriter, r *http.Request) error {
	if err := h.svc.RemoveFriend(r.Context(), me(r), r.PathValue("id")); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) leagues(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Leagues(r.Context(), me(r))
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"leagues": v})
}

func (h *Handlers) create(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Name string `json:"name"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	l, err := h.svc.CreateLeague(r.Context(), me(r), body.Name)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, l)
	return nil
}

func (h *Handlers) join(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Invite string `json:"invite"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.Join(r.Context(), me(r), body.Invite)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) get(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Get(r.Context(), me(r), r.PathValue("id"))
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) leave(w http.ResponseWriter, r *http.Request) error {
	if err := h.svc.Leave(r.Context(), me(r), r.PathValue("id")); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) removeMember(w http.ResponseWriter, r *http.Request) error {
	if err := h.svc.RemoveMember(r.Context(), me(r), r.PathValue("id"), r.PathValue("memberId")); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) board(w http.ResponseWriter, r *http.Request) error {
	period := r.URL.Query().Get("period")
	if period == "" {
		period = "week"
	}
	v, err := h.svc.Board(r.Context(), me(r), r.PathValue("id"), period)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"entries": v})
}

func (h *Handlers) adminList(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	v, err := h.svc.AdminList(r.Context(), ListQuery{Q: q.Get("q"), Status: q.Get("status"), Page: httpx.Page(r)})
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func adminID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return 0, leagueGone()
	}
	return id, nil
}

func (h *Handlers) adminGet(w http.ResponseWriter, r *http.Request) error {
	id, err := adminID(r)
	if err != nil {
		return err
	}
	v, err := h.svc.AdminGet(r.Context(), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminRemove(w http.ResponseWriter, r *http.Request) error {
	id, err := adminID(r)
	if err != nil {
		return err
	}
	userID, err := httpx.PathInt64(r, "userId", "player")
	if err != nil {
		return err
	}
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.AdminRemoveMember(r.Context(), auth.MustPrincipal(r.Context()), id, userID, body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminClose(w http.ResponseWriter, r *http.Request) error {
	id, err := adminID(r)
	if err != nil {
		return err
	}
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.AdminClose(r.Context(), auth.MustPrincipal(r.Context()), id, body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}
