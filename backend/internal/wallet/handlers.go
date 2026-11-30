package wallet

import (
	"net/http"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

func (h *Handlers) Mount(mux *http.ServeMux, requireUser func(http.Handler) http.Handler) {
	user := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, requireUser(httpx.Handle(fn))) }
	user("GET /v1/wallet", h.get)
	user("POST /v1/wallet/ad-reward", h.adReward)
	user("POST /v1/wallet/sponsored-refill", h.sponsoredRefill)
}

func (h *Handlers) get(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Get(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adReward(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		RequestID string `json:"requestId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.AdReward(r.Context(), auth.MustPrincipal(r.Context()).UserID, body.RequestID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) sponsoredRefill(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.SponsoredRefill(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}
