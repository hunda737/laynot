package auth

import (
	"crypto/sha256"
	"crypto/subtle"
	"net/http"
	"strings"

	"laynot/backend/internal/httpx"
)

// CheckBotSecret lets only our Telegram bot through. Every /v1/internal/ route must call it.
func CheckBotSecret(r *http.Request, secret string) error {
	if secret == "" {
		return httpx.NewError(http.StatusServiceUnavailable, "not_configured", "BOT_API_SECRET is not set")
	}
	given, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	// Hashing first makes both sides the same length, so the comparison leaks nothing.
	a, b := sha256.Sum256([]byte(given)), sha256.Sum256([]byte(secret))
	if subtle.ConstantTimeCompare(a[:], b[:]) != 1 {
		return httpx.Unauthorized("wrong bot secret")
	}
	return nil
}
