package minigame

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

func (h *Handlers) Mount(mux *http.ServeMux, requireUser func(http.Handler) http.Handler) {
	user := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, requireUser(httpx.Handle(fn))) }
	user("GET /v1/games", h.state)
	user("POST /v1/games/{game}/spend", h.spend)
	user("POST /v1/games/{game}/result", h.result)
	user("POST /v1/games/{game}/practice", h.practiceStart)
	user("POST /v1/games/{game}/practice/{id}/result", h.practiceResult)
}

func (h *Handlers) state(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.State(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) spend(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Kind      string `json:"kind"`
		RequestID string `json:"requestId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.Spend(r.Context(), auth.MustPrincipal(r.Context()).UserID, r.PathValue("game"), body.Kind, body.RequestID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) result(w http.ResponseWriter, r *http.Request) error {
	var in ResultInput
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	v, err := h.svc.Result(r.Context(), auth.MustPrincipal(r.Context()).UserID, r.PathValue("game"), in)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) practiceStart(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		RequestID string `json:"requestId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.PracticeStart(r.Context(), auth.MustPrincipal(r.Context()).UserID, r.PathValue("game"), body.RequestID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) practiceResult(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return httpx.NotFound("practice game not found")
	}
	var body struct {
		Won bool `json:"won"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.PracticeResult(r.Context(), auth.MustPrincipal(r.Context()).UserID, r.PathValue("game"), id, body.Won)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}
