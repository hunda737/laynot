// Package client says what the app that made a request can show. An app says it can draw a question's picture
// with ?pictures=1; an older copy still open on a phone doesn't, and must never be handed a picture question,
// nor a category it has no name for.
//
// There are three kinds of copy: the first can't show pictures; the next says ?pictures=1 but only has names for
// the ten built-in categories; the newest also says ?categories=1, because it takes the list from the server.
package client

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"laynot/backend/internal/httpx"
)

type key struct{}
type categoriesKey struct{}

// builtIn is the categories a copy that shows pictures has names for.
var builtIn = []string{"ethiopia", "geography", "football", "science", "movies", "entertainment", "general", "books", "flags", "capitals"}

// Middleware records what the caller can show.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The staff portal is served with the API, so its routes are always current.
		q, staff := r.URL.Query(), strings.HasPrefix(r.URL.Path, "/v1/admin/")
		if q.Get("pictures") == "1" || staff {
			ctx := With(r.Context())
			if q.Get("categories") == "1" || staff {
				ctx = context.WithValue(ctx, categoriesKey{}, true)
			}
			r = r.WithContext(ctx)
		}
		next.ServeHTTP(w, r)
	})
}

// With marks a context as coming from an app that shows pictures.
func With(ctx context.Context) context.Context { return context.WithValue(ctx, key{}, true) }

// Current reports whether the caller can show pictures and knows every built-in category.
func Current(ctx context.Context) bool {
	ok, _ := ctx.Value(key{}).(bool)
	return ok
}

// AnyCategory reports whether the caller takes the categories from the server, so it can name any of them, and
// the questions of a duel too.
func AnyCategory(ctx context.Context) bool {
	ok, _ := ctx.Value(categoriesKey{}).(bool)
	return ok
}

// OwnBank is an extra SQL condition on a questions row aliased q: only questions the caller's app was built with,
// for an older one that looks them up there. A question staff wrote has a creator. The first kind of copy also lacks
// the newer Capital Cities ("cap-…").
func OwnBank(ctx context.Context) string {
	switch {
	case AnyCategory(ctx):
		return ""
	case Current(ctx):
		return ` AND q.created_by IS NULL`
	}
	return NoPictures(ctx) + ` AND q.created_by IS NULL AND q.id NOT LIKE 'cap-%'`
}

// NoPictures is an extra SQL condition on a questions row aliased q: nothing for a current app, and no picture
// questions for an older one.
func NoPictures(ctx context.Context) string {
	if Current(ctx) {
		return ""
	}
	return ` AND q.picture = ''`
}

// Category is the category to tell this caller (see Label).
func Category(ctx context.Context, id string) string {
	return Label(id, !Current(ctx), !AnyCategory(ctx))
}

// Label is the name an app has for a category. One that only has the built-in names calls a newer category
// General, and the oldest kind doesn't know Capital Cities, whose first questions came from Geography.
func Label(id string, noPictures, onlyBuiltIn bool) string {
	switch {
	case noPictures && id == "capitals":
		return "geography"
	case onlyBuiltIn && id != "" && id != "mixed" && !slices.Contains(builtIn, id):
		return "general"
	}
	return id
}

// Knows reports whether the caller's app has a name and a screen for the category.
func Knows(ctx context.Context, category string) bool {
	if AnyCategory(ctx) {
		return true
	}
	return slices.Contains(builtIn, category) && (Current(ctx) || (category != "flags" && category != "capitals"))
}

// ErrUpdate refuses an older app something that holds a picture question. The status is 410 because every
// older app turns that into "closed" or "expired" on the screens that look a room or a duel up.
func ErrUpdate() error {
	return httpx.NewError(http.StatusGone, "update_required", "close and reopen the app to update it, then try again")
}
