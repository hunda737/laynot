package broadcast

import (
	"errors"
	"io"
	"net/http"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

type Handlers struct {
	svc       *Service
	botSecret string
}

func NewHandlers(svc *Service, botSecret string) *Handlers {
	return &Handlers{svc: svc, botSecret: botSecret}
}

// Mount registers the routes. Writing to every player is for admins only, not editors.
func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireAdmin func(http.Handler) http.Handler) {
	admin := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireAdmin(httpx.Handle(fn))))
	}
	bot := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
			if err := auth.CheckBotSecret(r, h.botSecret); err != nil {
				return err
			}
			return fn(w, r)
		}))
	}
	admin("GET /v1/admin/broadcasts", h.list)
	admin("POST /v1/admin/broadcasts", h.create)
	admin("POST /v1/admin/broadcasts/{id}/cancel", h.cancel)
	admin("POST /v1/admin/broadcast-images", h.upload)

	bot("POST "+NextPath, h.next)
	bot("GET /v1/internal/broadcasts/{id}/image", h.image)
	bot("POST /v1/internal/broadcasts/{id}/progress", h.progress)
}

// NextPath is asked for every few seconds, so it is left out of the access log.
const NextPath = httpx.QuietPath

func (h *Handlers) list(w http.ResponseWriter, r *http.Request) error {
	items, err := h.svc.List(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"broadcasts": items, "bot": h.svc.Bot()})
}

func (h *Handlers) create(w http.ResponseWriter, r *http.Request) error {
	var in Input
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	b, err := h.svc.Create(r.Context(), auth.MustPrincipal(r.Context()).UserID, in)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, b)
	return nil
}

func (h *Handlers) cancel(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "broadcast")
	if err != nil {
		return err
	}
	b, err := h.svc.Cancel(r.Context(), id)
	if err != nil {
		return err
	}
	return httpx.OK(w, b)
}

// upload takes the picture as the raw request body.
func (h *Handlers) upload(w http.ResponseWriter, r *http.Request) error {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxImageBytes))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return httpx.NewError(http.StatusRequestEntityTooLarge, "body_too_large", "the image is larger than 5 MB")
		}
		return httpx.BadRequest("bad_body", "could not read the upload")
	}
	id, err := h.svc.SaveImage(r.Context(), auth.MustPrincipal(r.Context()).UserID, data)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]int64{"id": id})
	return nil
}

func (h *Handlers) next(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Audience Counts `json:"audience"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	job, err := h.svc.Next(r.Context(), body.Audience)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"job": job})
}

func (h *Handlers) image(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "broadcast")
	if err != nil {
		return err
	}
	contentType, data, err := h.svc.Image(r.Context(), id)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", contentType)
	_, _ = w.Write(data)
	return nil
}

func (h *Handlers) progress(w http.ResponseWriter, r *http.Request) error {
	id, err := httpx.PathInt64(r, "id", "broadcast")
	if err != nil {
		return err
	}
	var p Progress
	if err := httpx.Decode(r, &p); err != nil {
		return err
	}
	cancelled, err := h.svc.Report(r.Context(), id, p)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]bool{"cancelled": cancelled})
}
