package prize

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireEditor, requireAdmin func(http.Handler) http.Handler) {
	user := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, requireUser(httpx.Handle(fn))) }
	editor := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireEditor(httpx.Handle(fn))))
	}
	admin := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireAdmin(httpx.Handle(fn))))
	}

	user("GET /v1/prizes", h.current)
	user("GET /v1/prizes/last-week", h.lastWeek)
	user("GET /v1/prizes/mine", h.mine)
	user("POST /v1/prizes/{id}/claim", h.claim)

	editor("GET /v1/admin/prizes/weeks", h.weeks)
	editor("GET /v1/admin/prizes/weeks/{week}", h.week)
	editor("GET /v1/admin/sponsors", h.sponsors)
	editor("POST /v1/admin/sponsors", h.createSponsor)
	editor("PATCH /v1/admin/sponsors/{id}", h.patchSponsor)

	admin("PUT /v1/admin/prizes/weeks/{week}", h.assign)
	admin("POST /v1/admin/prizes/weeks/{week}/settle", h.settle)
	admin("POST /v1/admin/prizes/weeks/{week}/resettle", h.resettle)
	admin("POST /v1/admin/prizes/{id}/paid", h.paid)
}

func pathID(r *http.Request, what string) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return 0, httpx.NotFound(what + " not found")
	}
	return id, nil
}

func (h *Handlers) current(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Current(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) lastWeek(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.LastWeek(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) mine(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Mine(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"prizes": v})
}

func (h *Handlers) claim(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "prize")
	if err != nil {
		return err
	}
	var body struct {
		Phone string `json:"phone"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.Claim(r.Context(), auth.MustPrincipal(r.Context()).UserID, id, body.Phone)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) weeks(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Weeks(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"weeks": v})
}

func (h *Handlers) week(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Week(r.Context(), r.PathValue("week"), auth.MustPrincipal(r.Context()).IsAdmin())
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) sponsors(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Sponsors(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"sponsors": v})
}

func (h *Handlers) createSponsor(w http.ResponseWriter, r *http.Request) error {
	var in SponsorInput
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	v, err := h.svc.CreateSponsor(r.Context(), in, auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, v)
	return nil
}

func (h *Handlers) patchSponsor(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "sponsor")
	if err != nil {
		return err
	}
	var in SponsorPatch
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	v, err := h.svc.PatchSponsor(r.Context(), id, in, auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) assign(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		SponsorID *int64 `json:"sponsorId"` // null: let rotation choose
		Amounts   []int  `json:"amounts"`   // empty: the defaults
	}
	if err := httpx.DecodeOptional(r, &body); err != nil {
		return err
	}
	if err := h.svc.AssignWeek(r.Context(), r.PathValue("week"), body.SponsorID, body.Amounts, auth.MustPrincipal(r.Context()).UserID); err != nil {
		return err
	}
	return h.respondWeek(w, r)
}

func (h *Handlers) settle(w http.ResponseWriter, r *http.Request) error {
	actor := auth.MustPrincipal(r.Context()).UserID
	if _, err := h.svc.Settle(r.Context(), r.PathValue("week"), &actor); err != nil {
		return err
	}
	return h.respondWeek(w, r)
}

func (h *Handlers) resettle(w http.ResponseWriter, r *http.Request) error {
	if err := h.svc.Resettle(r.Context(), r.PathValue("week"), auth.MustPrincipal(r.Context()).UserID); err != nil {
		return err
	}
	return h.respondWeek(w, r)
}

func (h *Handlers) paid(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "prize")
	if err != nil {
		return err
	}
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.DecodeOptional(r, &body); err != nil {
		return err
	}
	v, err := h.svc.MarkPaid(r.Context(), id, auth.MustPrincipal(r.Context()).UserID, body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

// respondWeek answers the admin week routes with the week as it stands now (these routes are admin only,
// so the payout numbers are included).
func (h *Handlers) respondWeek(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.Week(r.Context(), r.PathValue("week"), true)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}
