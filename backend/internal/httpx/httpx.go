// Package httpx holds the JSON, error and middleware helpers every handler uses.
package httpx

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"
)

// Error is an API error with a stable machine-readable code. Handlers return it and
// Handle turns it into {"error": {"code", "message"}} with the right status.
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
	// Details carries machine-readable extras, such as when a life comes back.
	Details map[string]any `json:"details,omitempty"`
}

// With returns a copy of the error with one detail added.
func (e *Error) With(key string, value any) *Error {
	c := *e
	c.Details = map[string]any{key: value}
	for k, v := range e.Details {
		c.Details[k] = v
	}
	c.Details[key] = value
	return &c
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func NewError(status int, code, msg string) *Error {
	return &Error{Status: status, Code: code, Message: msg}
}

func BadRequest(code, msg string) *Error { return NewError(http.StatusBadRequest, code, msg) }
func NotFound(msg string) *Error         { return NewError(http.StatusNotFound, "not_found", msg) }
func Conflict(code, msg string) *Error   { return NewError(http.StatusConflict, code, msg) }
func Forbidden(msg string) *Error        { return NewError(http.StatusForbidden, "forbidden", msg) }
func Unauthorized(msg string) *Error     { return NewError(http.StatusUnauthorized, "unauthorized", msg) }
func TooMany(msg string) *Error          { return NewError(http.StatusTooManyRequests, "rate_limited", msg) }

// HandlerFunc is an http handler that can return an error.
type HandlerFunc func(w http.ResponseWriter, r *http.Request) error

// Handle adapts a HandlerFunc. Unknown errors become a logged 500 that leaks nothing.
func Handle(fn HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := fn(w, r)
		if err == nil {
			return
		}
		var apiErr *Error
		if errors.As(err, &apiErr) {
			WriteJSON(w, apiErr.Status, map[string]any{"error": apiErr})
			return
		}
		slog.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "err", err)
		WriteJSON(w, http.StatusInternalServerError,
			map[string]any{"error": &Error{Code: "internal", Message: "something went wrong"}})
	})
}

func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func OK(w http.ResponseWriter, v any) error {
	WriteJSON(w, http.StatusOK, v)
	return nil
}

func NoContent(w http.ResponseWriter) error {
	w.WriteHeader(http.StatusNoContent)
	return nil
}

const maxBody = 64 << 10

// DecodeOptional is Decode for endpoints where the body may be left out entirely.
func DecodeOptional(r *http.Request, v any) error {
	err := Decode(r, v)
	var apiErr *Error
	if errors.As(err, &apiErr) && apiErr.Message == "request body is empty" {
		return nil
	}
	return err
}

// Decode reads a JSON body into v, rejecting unknown fields and bodies over 64KB.
func Decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return NewError(http.StatusRequestEntityTooLarge, "body_too_large", "request body is too large")
		}
		if errors.Is(err, io.EOF) {
			return BadRequest("bad_json", "request body is empty")
		}
		return BadRequest("bad_json", fmt.Sprintf("invalid JSON: %v", err))
	}
	if dec.More() {
		return BadRequest("bad_json", "request body has trailing data")
	}
	return nil
}

// PathInt64 reads a positive integer path value. what names the thing for the 404 ("referral not found"),
// because a malformed id and a missing one look the same to the caller.
func PathInt64(r *http.Request, name, what string) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || id < 1 {
		return 0, NotFound(what + " not found")
	}
	return id, nil
}

// Page reads ?page= (1-based). Anything missing or malformed is page 1.
func Page(r *http.Request) int {
	n, err := strconv.Atoi(r.URL.Query().Get("page"))
	if err != nil || n < 1 {
		return 1
	}
	return n
}

// PageSize is how many rows a staff list returns.
const PageSize = 50

// AllowTime lets one slow request take this long from now, past the server's usual read and write limits.
func AllowTime(w http.ResponseWriter, d time.Duration) {
	rc := http.NewResponseController(w)
	// The read limit counts too: when it passes, Go treats the caller as gone and cancels the request.
	_ = rc.SetReadDeadline(time.Now().Add(d))
	_ = rc.SetWriteDeadline(time.Now().Add(d))
}
