package auth

import (
	"context"
	"net/http"
	"strings"

	"laynot/backend/internal/httpx"
)

const (
	RolePlayer = "player"
	RoleEditor = "editor"
	RoleAdmin  = "admin"
)

// Principal is the signed-in caller, with the role and status read fresh from the database,
// so a ban or a role change applies on the next request rather than when the token expires.
type Principal struct {
	UserID int64
	Role   string
}

func (p Principal) IsAdmin() bool  { return p.Role == RoleAdmin }
func (p Principal) IsEditor() bool { return p.Role == RoleEditor || p.Role == RoleAdmin }

type ctxKey struct{}

func FromContext(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(ctxKey{}).(Principal)
	return p, ok
}

// MustPrincipal is for handlers mounted behind RequireUser.
func MustPrincipal(ctx context.Context) Principal {
	p, ok := FromContext(ctx)
	if !ok {
		panic("auth: handler mounted without RequireUser")
	}
	return p
}

func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, ctxKey{}, p)
}

// Lookup returns the user's current role and status ("active", "banned", "deleted").
type Lookup func(ctx context.Context, userID int64) (role, status string, err error)

// RequireUser accepts "Authorization: Bearer <access token>".
func RequireUser(t *Tokens, lookup Lookup) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
			raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
			if !ok || raw == "" {
				return httpx.Unauthorized("missing bearer token")
			}
			id, err := t.ParseAccess(raw)
			if err != nil {
				return httpx.NewError(http.StatusUnauthorized, "token_invalid", "access token is invalid or expired")
			}
			role, status, err := lookup(r.Context(), id)
			if err != nil {
				return err
			}
			switch status {
			case "active":
			case "banned":
				return httpx.NewError(http.StatusForbidden, "banned", "this account is banned")
			default:
				return httpx.NewError(http.StatusUnauthorized, "token_invalid", "account no longer exists")
			}
			next.ServeHTTP(w, r.WithContext(WithPrincipal(r.Context(), Principal{UserID: id, Role: role})))
			return nil
		})
	}
}

// RequireRole must sit behind RequireUser. Admins pass every role check.
func RequireRole(role string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
			p := MustPrincipal(r.Context())
			if p.Role != RoleAdmin && p.Role != role {
				return httpx.Forbidden("you don't have access to this")
			}
			next.ServeHTTP(w, r)
			return nil
		})
	}
}
