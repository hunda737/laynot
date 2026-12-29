package duel

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

// Mount registers the routes. Staff reads are open to editors; voiding is admin only.
func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireEditor, requireAdmin func(http.Handler) http.Handler) {
	user := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(httpx.Handle(fn))) }
	editor := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(requireEditor(httpx.Handle(fn)))) }
	admin := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(requireAdmin(httpx.Handle(fn)))) }

	user("GET /v1/duels", h.list)
	user("POST /v1/duels", h.create)
	user("POST /v1/duels/join", h.join)
	user("GET /v1/duels/{id}/questions", h.questions)
	user("POST /v1/duels/{id}/turn", h.turn)
	user("POST /v1/duels/{id}/claim", h.claim)

	editor("GET /v1/admin/duels", h.adminList)
	editor("GET /v1/admin/duels/{id}", h.adminGet)
	admin("POST /v1/admin/duels/{id}/void", h.adminVoid)
}

func me(r *http.Request) int64 { return auth.MustPrincipal(r.Context()).UserID }

func (h *Handlers) list(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.List(r.Context(), me(r))
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"duels": v})
}

func (h *Handlers) create(w http.ResponseWriter, r *http.Request) error {
	var in CreateInput
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	v, err := h.svc.Create(r.Context(), me(r), in)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, v)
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

func (h *Handlers) questions(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "duel")
	if err != nil {
		return err
	}
	v, err := h.svc.QuestionsOf(r.Context(), me(r), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"questions": v})
}

func (h *Handlers) turn(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "duel")
	if err != nil {
		return err
	}
	var body struct {
		Answers []TurnAnswer `json:"answers"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.Turn(r.Context(), me(r), id, body.Answers)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) claim(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "duel")
	if err != nil {
		return err
	}
	v, err := h.svc.Claim(r.Context(), me(r), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminList(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	v, err := h.svc.AdminList(r.Context(), ListQuery{Status: q.Get("status"), Q: q.Get("q"), Page: httpx.Page(r)})
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func adminID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return 0, gone()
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

func (h *Handlers) adminVoid(w http.ResponseWriter, r *http.Request) error {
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
	v, err := h.svc.Void(r.Context(), auth.MustPrincipal(r.Context()), id, body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}
