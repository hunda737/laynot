package picture

import (
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/httpx"
)

const publicPath = "/v1/pictures/"

// IsPublic picks out the picture downloads. An image tag can't send a token, and a whole room on one Wi-Fi asks
// for the same picture at once, so the rate limiter treats these like the other requests without a header.
func IsPublic(r *http.Request) bool {
	return r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, publicPath)
}

// Mount serves pictures to anyone and lets editors add them.
func Mount(mux *http.ServeMux, pool *pgxpool.Pool, links *Fetcher, requireUser, requireEditor func(http.Handler) http.Handler) {
	editor := func(pattern string, fn httpx.HandlerFunc) {
		mux.Handle(pattern, requireUser(requireEditor(httpx.Handle(fn))))
	}

	mux.Handle("GET "+publicPath+"{key}", httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		contentType, data, err := Get(r.Context(), pool, r.PathValue("key"))
		if err != nil {
			return err
		}
		w.Header().Set("Content-Type", contentType)
		// The key is made from the bytes, so what it names never changes.
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(data)
		return nil
	}))

	editor("GET /v1/admin/pictures/flags", func(w http.ResponseWriter, r *http.Request) error {
		return httpx.OK(w, map[string]any{"flags": Flags()})
	})

	// The picture is the raw request body; its file name is never sent.
	editor("POST /v1/admin/pictures", func(w http.ResponseWriter, r *http.Request) error {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxBytes))
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				return httpx.NewError(http.StatusRequestEntityTooLarge, "body_too_large", "the picture is larger than 2 MB")
			}
			return httpx.BadRequest("bad_body", "could not read the upload")
		}
		key, err := Save(r.Context(), pool, auth.MustPrincipal(r.Context()).UserID, data)
		if err != nil {
			return err
		}
		httpx.WriteJSON(w, http.StatusCreated, map[string]string{"key": key})
		return nil
	})

	editor("POST /v1/admin/pictures/link", func(w http.ResponseWriter, r *http.Request) error {
		var body struct {
			URL string `json:"url"`
		}
		if err := httpx.Decode(r, &body); err != nil {
			return err
		}
		httpx.AllowTime(w, 2*linkTimeout)
		key, err := links.SaveLink(r.Context(), pool, auth.MustPrincipal(r.Context()).UserID, body.URL)
		if err != nil {
			return err
		}
		httpx.WriteJSON(w, http.StatusCreated, map[string]string{"key": key})
		return nil
	})
}
