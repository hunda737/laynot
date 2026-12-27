package httpx

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

type ctxKey int

const requestIDKey ctxKey = iota

func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey).(string)
	return id
}

// Chain applies middleware so the first one listed runs first.
func Chain(h http.Handler, mw ...func(http.Handler) http.Handler) http.Handler {
	for i := len(mw) - 1; i >= 0; i-- {
		h = mw[i](h)
	}
	return h
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController (and WebSocket libraries) reach the real writer,
// so a connection can be hijacked or flushed through the logging wrapper.
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// Flush passes through, so streaming responses are not buffered by the wrapper.
func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Hijack passes through for WebSocket upgrades.
func (s *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := s.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, http.ErrNotSupported
	}
	return h.Hijack()
}

// QuietPath is where our bot asks for work every few seconds. Only its failures are logged.
const QuietPath = "/v1/internal/broadcasts/next"

// Logging assigns a request id and writes one access-log line per request.
func Logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		id := hex.EncodeToString(b)
		w.Header().Set("X-Request-Id", id)
		r = r.WithContext(context.WithValue(r.Context(), requestIDKey, id))

		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		start := time.Now()
		next.ServeHTTP(rec, r)
		if r.URL.Path == QuietPath && rec.status < 400 {
			return
		}
		slog.Info("http", "id", id, "method", r.Method, "path", r.URL.Path,
			"status", rec.status, "ms", time.Since(start).Milliseconds())
	})
}

func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				slog.Error("panic", "id", RequestID(r.Context()), "value", v, "stack", string(debug.Stack()))
				WriteJSON(w, http.StatusInternalServerError,
					map[string]any{"error": &Error{Code: "internal", Message: "something went wrong"}})
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// CORS allows the listed origins (the Mini App, the Expo web dev server).
func CORS(origins []string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" && (slices.Contains(origins, origin) || slices.Contains(origins, "*")) {
				h := w.Header()
				h.Set("Access-Control-Allow-Origin", origin)
				h.Add("Vary", "Origin")
				h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				h.Set("Access-Control-Max-Age", "600")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// ClientIP is the remote address. Behind a proxy, set TRUST_PROXY and it uses the first X-Forwarded-For hop.
func ClientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
			first, _, _ := strings.Cut(fwd, ",")
			return strings.TrimSpace(first)
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// IPLimiter is a per-key token bucket held in memory. Good enough for a single instance;
// the OTP limits that matter for cost are enforced in the database.
type IPLimiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket
	limit   rate.Limit
	burst   int
}

type bucket struct {
	lim  *rate.Limiter
	seen time.Time
}

func NewIPLimiter(perSecond float64, burst int) *IPLimiter {
	l := &IPLimiter{buckets: map[string]*bucket{}, limit: rate.Limit(perSecond), burst: burst}
	go l.sweep()
	return l
}

func (l *IPLimiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{lim: rate.NewLimiter(l.limit, l.burst)}
		l.buckets[key] = b
	}
	b.seen = time.Now()
	return b.lim.Allow()
}

func (l *IPLimiter) sweep() {
	for range time.Tick(5 * time.Minute) {
		l.mu.Lock()
		for k, b := range l.buckets {
			if time.Since(b.seen) > 10*time.Minute {
				delete(l.buckets, k)
			}
		}
		l.mu.Unlock()
	}
}

// SharedFactor is how many times a signed-in player's limit one address gets for signed-in requests, so a
// hall full of players on one Wi-Fi is not turned away.
const SharedFactor = 10

// Limits are the request budgets.
type Limits struct {
	strict *IPLimiter // per address: signing in, and anything without a good token
	player *IPLimiter // per signed-in player
	shared *IPLimiter // per address, for signed-in requests and room sockets
}

// NewLimits allows perSecond requests a second, with bursts of twice that, to each player and to each
// address without a sign-in; an address gets SharedFactor times as much for signed-in players.
func NewLimits(perSecond float64) *Limits {
	burst := max(int(perSecond*2), 1)
	return &Limits{
		strict: NewIPLimiter(perSecond, burst),
		player: NewIPLimiter(perSecond, burst),
		shared: NewIPLimiter(perSecond*SharedFactor, burst*SharedFactor),
	}
}

// RateLimit applies the limits. user checks an access token's signature and expiry without touching the
// database. socket picks out requests that can't carry a token because a browser can't set headers on them;
// they are checked by their first message instead.
func RateLimit(l *Limits, trustProxy bool, user func(token string) (int64, error), socket func(*http.Request) bool) func(http.Handler) http.Handler {
	allow := func(r *http.Request) bool {
		ip := ClientIP(r, trustProxy)
		if socket(r) {
			return l.shared.Allow(ip)
		}
		if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
			if id, err := user(token); err == nil {
				// The player first, so one who is over their own limit doesn't spend the address's.
				return l.player.Allow(strconv.FormatInt(id, 10)) && l.shared.Allow(ip)
			}
		}
		return l.strict.Allow(ip)
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !allow(r) {
				WriteJSON(w, http.StatusTooManyRequests,
					map[string]any{"error": TooMany("too many requests, slow down")})
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
