package referral

import (
	"net/http"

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

	user("GET /v1/referrals/config", h.config)
	user("GET /v1/referrals/me", h.me)
	user("POST /v1/referrals/claim", h.claim)
	user("POST /v1/referrals/qualified", h.qualified)

	editor("GET /v1/admin/referrals/settings", h.getSettings)
	admin("PUT /v1/admin/referrals/settings", h.putSettings)
	editor("GET /v1/admin/referrals", h.list)
	admin("POST /v1/admin/referrals/{id}/revoke", h.revoke)
	admin("PATCH /v1/admin/referrals/{id}", h.flag)
}

func (h *Handlers) config(w http.ResponseWriter, r *http.Request) error {
	c, err := h.svc.Config(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, c)
}

func (h *Handlers) me(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Me(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) claim(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if err := h.svc.Claim(r.Context(), auth.MustPrincipal(r.Context()).UserID, body.Code); err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"ok": true})
}

func (h *Handlers) qualified(w http.ResponseWriter, r *http.Request) error {
	coins, err := h.svc.ReportQualified(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"coins": coins})
}

func (h *Handlers) getSettings(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Settings(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) putSettings(w http.ResponseWriter, r *http.Request) error {
	var c Config
	if err := httpx.Decode(r, &c); err != nil {
		return err
	}
	v, err := h.svc.UpdateSettings(r.Context(), auth.MustPrincipal(r.Context()), c)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) list(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	v, err := h.svc.List(r.Context(), ListQuery{Status: q.Get("status"), Q: q.Get("q"), Flagged: q.Get("flagged") == "true", Page: httpx.Page(r)})
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) revoke(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "referral")
	if err != nil {
		return err
	}
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.Revoke(r.Context(), auth.MustPrincipal(r.Context()), id, body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) flag(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "referral")
	if err != nil {
		return err
	}
	var body struct {
		Flagged *bool `json:"flagged"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if body.Flagged == nil {
		return httpx.BadRequest("flagged_required", "say whether to flag or clear the flag")
	}
	v, err := h.svc.Flag(r.Context(), auth.MustPrincipal(r.Context()), id, *body.Flagged)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}
