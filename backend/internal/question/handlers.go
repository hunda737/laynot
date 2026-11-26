package question

import (
	"net/http"
	"strconv"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct{ svc *Service }

func NewHandlers(svc *Service) *Handlers { return &Handlers{svc: svc} }

// Mount registers player routes behind requireUser and admin routes behind requireUser + requireEditor.
// Admin-only actions are checked inside the service.
func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireEditor func(http.Handler) http.Handler) {
	user := func(pattern string, fn httpx.HandlerFunc) { mux.Handle(pattern, requireUser(httpx.Handle(fn))) }
	editor := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireEditor(httpx.Handle(fn))))
	}

	user("GET /v1/categories", h.categories)
	user("GET /v1/practice", h.practice)
	user("POST /v1/questions/{id}/report", h.report)
	user("GET /v1/daily", h.dailyState)
	user("POST /v1/daily/next", h.dailyNext)
	user("POST /v1/daily/answer", h.dailyAnswer)

	editor("GET /v1/admin/questions", h.adminList)
	editor("POST /v1/admin/questions", h.adminCreate)
	editor("GET /v1/admin/questions/{id}", h.adminGet)
	editor("PATCH /v1/admin/questions/{id}", h.adminUpdate)
	editor("POST /v1/admin/questions/{id}/{action}", h.adminTransition)
	editor("GET /v1/admin/reports", h.adminReports)
	editor("POST /v1/admin/reports/{id}/resolve", h.adminResolve)
	editor("GET /v1/admin/daily/{day}", h.adminDaily)
}

// --- Player ----------------------------------------------------------------------------------

func (h *Handlers) categories(w http.ResponseWriter, r *http.Request) error {
	cats, err := h.svc.Categories(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"categories": cats})
}

func (h *Handlers) practice(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	n := 5
	if s := q.Get("n"); s != "" {
		var err error
		if n, err = strconv.Atoi(s); err != nil {
			return httpx.BadRequest("n_invalid", "n must be a number")
		}
	}
	list, err := h.svc.Practice(r.Context(), q.Get("category"), q.Get("level"), n)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"questions": list})
}

func (h *Handlers) report(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Reason string `json:"reason"`
		Note   string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	p := auth.MustPrincipal(r.Context())
	if err := h.svc.Report(r.Context(), p.UserID, r.PathValue("id"), body.Reason, body.Note); err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]bool{"reported": true})
	return nil
}

func (h *Handlers) dailyState(w http.ResponseWriter, r *http.Request) error {
	st, err := h.svc.State(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, st)
}

func (h *Handlers) dailyNext(w http.ResponseWriter, r *http.Request) error {
	res, err := h.svc.Next(r.Context(), auth.MustPrincipal(r.Context()).UserID)
	if err != nil {
		return err
	}
	return httpx.OK(w, res)
}

func (h *Handlers) dailyAnswer(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Idx  *int `json:"idx"`
		Pick *int `json:"pick"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if body.Idx == nil {
		return httpx.BadRequest("idx_required", "idx is required")
	}
	res, err := h.svc.Answer(r.Context(), auth.MustPrincipal(r.Context()).UserID, *body.Idx, body.Pick)
	if err != nil {
		return err
	}
	return httpx.OK(w, res)
}

// --- Admin -----------------------------------------------------------------------------------

func (h *Handlers) adminList(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	page, _ := strconv.Atoi(q.Get("page"))
	list, total, err := h.svc.List(r.Context(), ListFilter{
		Status: q.Get("status"), Category: q.Get("category"), Difficulty: q.Get("difficulty"),
		Query: q.Get("q"), Page: page,
	})
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"questions": list, "total": total, "page": max(page, 1)})
}

func (h *Handlers) adminCreate(w http.ResponseWriter, r *http.Request) error {
	var body Content
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	q, err := h.svc.Create(r.Context(), auth.MustPrincipal(r.Context()), body)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, q)
	return nil
}

func (h *Handlers) adminGet(w http.ResponseWriter, r *http.Request) error {
	d, err := h.svc.Detail(r.Context(), r.PathValue("id"))
	if err != nil {
		return err
	}
	return httpx.OK(w, d)
}

func (h *Handlers) adminUpdate(w http.ResponseWriter, r *http.Request) error {
	var body ContentPatch
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	q, err := h.svc.Update(r.Context(), auth.MustPrincipal(r.Context()), r.PathValue("id"), body)
	if err != nil {
		return err
	}
	return httpx.OK(w, q)
}

func (h *Handlers) adminTransition(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.DecodeOptional(r, &body); err != nil {
		return err
	}
	q, err := h.svc.Transition(r.Context(), auth.MustPrincipal(r.Context()), r.PathValue("id"), r.PathValue("action"), body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, q)
}

func (h *Handlers) adminReports(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	status := q.Get("status")
	if status == "" {
		status = "open"
	} else if status == "all" {
		status = ""
	}
	page, _ := strconv.Atoi(q.Get("page"))
	list, err := h.svc.Reports(r.Context(), status, q.Get("question"), page)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"reports": list, "page": max(page, 1)})
}

func (h *Handlers) adminResolve(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return httpx.NotFound("report not found")
	}
	var body struct {
		Status string `json:"status"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if err := h.svc.ResolveReport(r.Context(), auth.MustPrincipal(r.Context()), id, body.Status); err != nil {
		return err
	}
	return httpx.NoContent(w)
}

func (h *Handlers) adminDaily(w http.ResponseWriter, r *http.Request) error {
	p, err := h.svc.PreviewDay(r.Context(), r.PathValue("day"))
	if err != nil {
		return err
	}
	return httpx.OK(w, p)
}
