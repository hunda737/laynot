package question

import (
	"net/http"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

// MountCategories registers the category routes. The list players see needs no sign-in, because the app draws
// its welcome screen from it. Editors read the staff list; only admins change it.
func (h *Handlers) MountCategories(mux *http.ServeMux, requireUser, requireEditor, requireAdmin func(http.Handler) http.Handler) {
	admin := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireAdmin(httpx.Handle(fn))))
	}
	mux.Handle("GET /v1/categories", httpx.Handle(h.categories))
	mux.Handle("GET /v1/admin/categories", requireUser(requireEditor(httpx.Handle(h.staffCategories))))
	admin("POST /v1/admin/categories", h.categoryCreate)
	admin("PUT /v1/admin/categories/order", h.categoryOrder)
	admin("PATCH /v1/admin/categories/{id}", h.categoryUpdate)
	admin("DELETE /v1/admin/categories/{id}", h.categoryDelete)
}

func (h *Handlers) categories(w http.ResponseWriter, r *http.Request) error {
	cats, err := h.svc.Categories(r.Context())
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	return httpx.OK(w, map[string]any{"categories": cats})
}

func (h *Handlers) staffCategories(w http.ResponseWriter, r *http.Request) error {
	cats, err := h.svc.StaffCategories(r.Context())
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"categories": cats})
}

func (h *Handlers) categoryCreate(w http.ResponseWriter, r *http.Request) error {
	var in CategoryInput
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	c, err := h.svc.CreateCategory(r.Context(), auth.MustPrincipal(r.Context()), in)
	if err != nil {
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, c)
	return nil
}

func (h *Handlers) categoryUpdate(w http.ResponseWriter, r *http.Request) error {
	var in CategoryInput
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	c, err := h.svc.UpdateCategory(r.Context(), auth.MustPrincipal(r.Context()), r.PathValue("id"), in)
	if err != nil {
		return err
	}
	return httpx.OK(w, c)
}

func (h *Handlers) categoryOrder(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		IDs []string `json:"ids"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		return err
	}
	cats, err := h.svc.OrderCategories(r.Context(), auth.MustPrincipal(r.Context()), in.IDs)
	if err != nil {
		return err
	}
	return httpx.OK(w, map[string]any{"categories": cats})
}

func (h *Handlers) categoryDelete(w http.ResponseWriter, r *http.Request) error {
	if err := h.svc.DeleteCategory(r.Context(), r.PathValue("id")); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
