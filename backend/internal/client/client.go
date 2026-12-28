// Package client says what the app that made a request can show. An app says it can draw a question's picture
// with ?pictures=1; an older copy still open on a phone doesn't, and must never be handed a picture question,
// nor a category it has no name for.
package client

import (
	"context"
	"net/http"
	"strings"

	"laynot/backend/internal/httpx"
)

type key struct{}

// Middleware records what the caller can show.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The staff portal is served with the API, so its routes are always current.
		if r.URL.Query().Get("pictures") == "1" || strings.HasPrefix(r.URL.Path, "/v1/admin/") {
			r = r.WithContext(With(r.Context()))
		}
		next.ServeHTTP(w, r)
	})
}

// With marks a context as coming from a current app.
func With(ctx context.Context) context.Context { return context.WithValue(ctx, key{}, true) }

// Current reports whether the caller can show pictures and knows the newest categories.
func Current(ctx context.Context) bool {
	ok, _ := ctx.Value(key{}).(bool)
	return ok
}

// NoPictures is an extra SQL condition on a questions row aliased q: nothing for a current app, and no picture
// questions for an older one.
func NoPictures(ctx context.Context) string {
	if Current(ctx) {
		return ""
	}
	return ` AND q.picture = ''`
}

// Category is the category to tell this caller. An older app doesn't know Capital Cities, whose first questions
// came from Geography.
func Category(ctx context.Context, id string) string {
	if !Current(ctx) && id == "capitals" {
		return "geography"
	}
	return id
}

// Knows reports whether the caller's app has a name and a screen for the category.
func Knows(ctx context.Context, category string) bool {
	return Current(ctx) || (category != "flags" && category != "capitals")
}

// ErrUpdate refuses an older app something that holds a picture question. The status is 410 because every
// older app turns that into "closed" or "expired" on the screens that look a room or a duel up.
func ErrUpdate() error {
	return httpx.NewError(http.StatusGone, "update_required", "close and reopen the app to update it, then try again")
}
