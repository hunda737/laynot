package play

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireEditor func(http.Handler) http.Handler) {
	user := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, requireUser(httpx.Handle(fn))) }
	editor := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireEditor(httpx.Handle(fn))))
	}
	user("GET /v1/topics", h.topics)
	user("POST /v1/topics/{category}/rounds", h.start)
	user("POST /v1/rounds/{id}/answer", h.answer)
	user("POST /v1/rounds/{id}/hint", h.hint)
	user("POST /v1/rounds/{id}/double", h.double)
	editor("GET /v1/admin/pool/health", h.health)
}

func (h *Handlers) health(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.PoolHealth(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func roundID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return 0, httpx.NotFound("round not found")
	}
	return id, nil
}

func (h *Handlers) topics(w http.ResponseWriter, r *http.Request) error {
	list, err := h.svc.Topics(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"topics": list})
}

func (h *Handlers) start(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Mode string `json:"mode"`
	}
	if err := httpx.DecodeOptional(r, &body); err != nil {
		return err
	}
	v, err := h.svc.StartRound(r.Context(), auth.MustPrincipal(r.Context()).UserID, r.PathValue("category"), body.Mode)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) answer(w http.ResponseWriter, r *http.Request) error {
	id, err := roundID(r)
	if err != nil {
		return err
	}
	var body struct {
		Idx       *int   `json:"idx"`
		Pick      *int   `json:"pick"`
		RequestID string `json:"requestId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if body.Idx == nil {
		return httpx.BadRequest("idx_required", "idx is required")
	}
	res, err := h.svc.Answer(r.Context(), auth.MustPrincipal(r.Context()).UserID, id, *body.Idx, body.Pick, body.RequestID)
	if err != nil {
		return err
	}
	return httpx.OK(w, res)
}

func (h *Handlers) hint(w http.ResponseWriter, r *http.Request) error {
	id, err := roundID(r)
	if err != nil {
		return err
	}
	var body struct {
		Type      string `json:"type"`
		RequestID string `json:"requestId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	hint, skipped, err := h.svc.Hint(r.Context(), auth.MustPrincipal(r.Context()).UserID, id, body.Type, body.RequestID)
	if err != nil {
		return err
	}
	if skipped != nil {
		return httpx.OK(w, skipped)
	}
	return httpx.OK(w, hint)
}

func (h *Handlers) double(w http.ResponseWriter, r *http.Request) error {
	id, err := roundID(r)
	if err != nil {
		return err
	}
	var body struct {
		RequestID string `json:"requestId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	res, err := h.svc.Double(r.Context(), auth.MustPrincipal(r.Context()).UserID, id, body.RequestID)
	if err != nil {
		return err
	}
	return httpx.OK(w, res)
}
