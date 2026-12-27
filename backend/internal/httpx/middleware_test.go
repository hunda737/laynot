package httpx

import (
	"bufio"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestCORSAllowsPut(t *testing.T) {
	h := CORS([]string{"http://localhost:5173"})(http.NotFoundHandler())
	req := httptest.NewRequest(http.MethodOptions, "/v1/admin/settings", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if got := rec.Header().Get("Access-Control-Allow-Methods"); !strings.Contains(got, "PUT") {
		t.Fatalf("preflight must allow PUT, got %q", got)
	}
}

// A real server through the Logging wrapper must still be able to hijack the connection,
// otherwise no WebSocket can ever upgrade.
func TestLoggingKeepsHijackAndUnwrap(t *testing.T) {
	var hijacked, unwrapped bool
	srv := httptest.NewServer(Logging(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, unwrapped = w.(interface{ Unwrap() http.ResponseWriter })
		conn, _, err := http.NewResponseController(w).Hijack()
		if err == nil {
			hijacked = true
			_ = conn.Close()
		}
	})))
	defer srv.Close()
	c, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_, _ = c.Write([]byte("GET / HTTP/1.1\r\nHost: x\r\n\r\n"))
	_, _ = bufio.NewReader(c).ReadByte() // wait for the server to close
	if !unwrapped || !hijacked {
		t.Fatalf("unwrapped=%v hijacked=%v", unwrapped, hijacked)
	}
}

func TestRateLimitTiers(t *testing.T) {
	user := func(token string) (int64, error) {
		if id, err := strconv.ParseInt(token, 10, 64); err == nil {
			return id, nil
		}
		return 0, errors.New("bad token") // made up or expired: ParseAccess refuses both
	}
	socket := func(r *http.Request) bool { return r.URL.Path == "/socket" }
	// Bursts of 4, refilling too slowly to matter here.
	h := RateLimit(NewLimits(2), false, user, socket)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	allowed := func(ip, path, token string, n int) (ok int) {
		for range n {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.RemoteAddr = ip + ":1"
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code == http.StatusOK {
				ok++
			}
		}
		return ok
	}
	if n := allowed("10.0.0.1", "/x", "", 10); n != 4 {
		t.Fatalf("signed out: %d", n)
	}
	if n := allowed("10.0.0.1", "/x", "nonsense", 10); n != 0 {
		t.Fatalf("a bad token shares the signed-out budget: %d", n)
	}
	// Each player has their own budget, and the address allows ten players' worth.
	if n := allowed("10.0.0.1", "/x", "1", 10); n != 4 {
		t.Fatalf("one player: %d", n)
	}
	if n := allowed("10.0.0.1", "/x", "2", 10); n != 4 {
		t.Fatalf("one player must not use up another's: %d", n)
	}
	for id := 3; id <= 10; id++ {
		allowed("10.0.0.1", "/x", strconv.Itoa(id), 4)
	}
	if n := allowed("10.0.0.1", "/x", "11", 4); n != 0 {
		t.Fatalf("the address's own limit: %d", n)
	}
	if n := allowed("10.0.0.2", "/socket", "", 100); n != 40 {
		t.Fatalf("sockets get the address limit: %d", n)
	}
}
