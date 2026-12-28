package question

import (
	"bytes"
	"errors"
	"io"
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
	user("GET /v1/daily/leaderboard", h.dailyBoard)
	user("GET /v1/weekly/leaderboard", h.weeklyBoard)

	editor("GET /v1/admin/questions", h.adminList)
	editor("POST /v1/admin/questions", h.adminCreate)
	editor("POST /v1/admin/questions/import", h.adminImport)
	editor("POST /v1/admin/questions/bulk", h.adminBulk)
	editor("GET /v1/admin/questions/attention", h.adminAttention)
	editor("GET /v1/admin/questions/{id}", h.adminGet)
	editor("PATCH /v1/admin/questions/{id}", h.adminUpdate)
	editor("POST /v1/admin/questions/{id}/{action}", h.adminTransition)
	editor("GET /v1/admin/reports", h.adminReports)
	editor("POST /v1/admin/reports/{id}/resolve", h.adminResolve)
	editor("GET /v1/admin/daily", h.adminSchedule)
	editor("POST /v1/admin/daily/autofill", h.adminWeekAutofill)
	editor("GET /v1/admin/daily/{day}", h.adminDaily)
	editor("PUT /v1/admin/daily/{day}", h.adminDayReplace)
	editor("POST /v1/admin/daily/{day}/approve", h.adminDayApprove)
	editor("POST /v1/admin/daily/{day}/autofill", h.adminDayAutofill)
	editor("GET /v1/admin/daily/{day}/candidates", h.adminDayCandidates)
	h.mountPools(editor)
	editor("GET /v1/admin/settings", h.adminGetSettings)
	editor("PUT /v1/admin/settings", h.adminPutSettings)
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

func (h *Handlers) dailyBoard(w http.ResponseWriter, r *http.Request) error {
	b, err := h.svc.Leaderboard(r.Context(), auth.MustPrincipal(r.Context()).UserID, r.URL.Query().Get("day"))
	if err != nil {
		return err
	}
	return httpx.OK(w, b)
}

func (h *Handlers) weeklyBoard(w http.ResponseWriter, r *http.Request) error {
	p := auth.MustPrincipal(r.Context())
	b, err := h.svc.WeeklyLeaderboardAs(r.Context(), p.UserID, r.URL.Query().Get("week"), p.IsEditor())
	if err != nil {
		return err
	}
	return httpx.OK(w, b)
}

func (h *Handlers) dailyAnswer(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Idx  *int `json:"idx"`
		Pick *int `json:"pick"`
		// How long the phone says the player took. Optional; it is only used within a few seconds of
		// the server's own measurement.
		ClientMs *int `json:"clientMs"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if body.Idx == nil {
		return httpx.BadRequest("idx_required", "idx is required")
	}
	res, err := h.svc.Answer(r.Context(), auth.MustPrincipal(r.Context()).UserID, *body.Idx, body.Pick, body.ClientMs)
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
		Query: q.Get("q"), Daily: q.Get("daily"), Page: page,
	})
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"questions": list, "total": total, "page": max(page, 1)})
}

func (h *Handlers) adminCreate(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Content
		LivePool *int64 `json:"livePool"` // the live pool it is written for, if any
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	var pool int64
	if body.LivePool != nil {
		if pool = *body.LivePool; pool < 1 {
			return errNoPool
		}
	}
	q, err := h.svc.Create(r.Context(), auth.MustPrincipal(r.Context()), body.Content, pool)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, q)
	return nil
}

// adminImport takes a CSV as the raw request body. With ?dryRun=true it only checks the file. A real
// run with problems answers 422 and the same report, and creates nothing. ?livePool=<id> writes them all for
// that live pool.
func (h *Handlers) adminImport(w http.ResponseWriter, r *http.Request) error {
	dryRun, _ := strconv.ParseBool(r.URL.Query().Get("dryRun"))
	var pool int64
	if v := r.URL.Query().Get("livePool"); v != "" {
		var err error
		if pool, err = strconv.ParseInt(v, 10, 64); err != nil || pool < 1 {
			return errNoPool
		}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxImportBytes))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return httpx.NewError(http.StatusRequestEntityTooLarge, "body_too_large", "the file is larger than 2 MB")
		}
		return httpx.BadRequest("bad_body", "could not read the upload")
	}
	rep, err := h.svc.Import(r.Context(), auth.MustPrincipal(r.Context()), bytes.NewReader(body), dryRun, pool)
	if err != nil {
		return err
	}
	status := http.StatusOK
	if !dryRun && len(rep.Errors) > 0 {
		status = http.StatusUnprocessableEntity
	}
	httpx.WriteJSON(w, status, rep)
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
	out := struct {
		*Question
		// Set when a question many players have already seen is reserved for the Daily Challenge:
		// they would have an edge on the leaderboard.
		Exposure *Exposure `json:"exposure,omitempty"`
	}{Question: q}
	if body.Daily != nil && *body.Daily {
		if n, err := h.svc.Exposure(r.Context(), q.ID); err != nil {
			return err
		} else if n > 0 {
			out.Exposure = &Exposure{Players: n}
		}
	}
	return httpx.OK(w, out)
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

func (h *Handlers) adminBulk(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		IDs    []string `json:"ids"`
		Action string   `json:"action"`
		Note   string   `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	out, err := h.svc.Bulk(r.Context(), auth.MustPrincipal(r.Context()), body.IDs, body.Action, body.Note)
	if err != nil {
		return err
	}
	return httpx.OK(w, out)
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

func (h *Handlers) adminSchedule(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	list, err := h.svc.Schedule(r.Context(), q.Get("from"), q.Get("to"))
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"days": list})
}

func (h *Handlers) adminDayReplace(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		QuestionIDs []string `json:"questionIds"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	v, err := h.svc.ReplaceDay(r.Context(), r.PathValue("day"), body.QuestionIDs)
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminDayApprove(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.ApproveDay(r.Context(), auth.MustPrincipal(r.Context()), r.PathValue("day"))
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminDayAutofill(w http.ResponseWriter, r *http.Request) error {
	v, err := h.svc.AutofillDay(r.Context(), r.PathValue("day"))
	if err != nil {
		return err
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminWeekAutofill(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := httpx.DecodeOptional(r, &body); err != nil {
		return err
	}
	days, err := h.svc.AutofillWeek(r.Context(), body.From, body.To)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"days": days})
}

func (h *Handlers) adminDayCandidates(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	page, _ := strconv.Atoi(q.Get("page"))
	list, err := h.svc.Candidates(r.Context(), r.PathValue("day"), q.Get("level"), q.Get("category"), q.Get("q"), page)
	if err != nil {
		return err
	}
	return httpx.OK(w, list)
}

func (h *Handlers) adminGetSettings(w http.ResponseWriter, r *http.Request) error {
	st, err := h.svc.GetSettings(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, st)
}

func (h *Handlers) adminPutSettings(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		DailyCount int `json:"dailyCount"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	st, err := h.svc.UpdateSettings(r.Context(), auth.MustPrincipal(r.Context()), body.DailyCount)
	if err != nil {
		return err
	}
	return httpx.OK(w, st)
}

func (h *Handlers) adminAttention(w http.ResponseWriter, r *http.Request) error {
	list, err := h.svc.Attention(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"questions": list})
}
