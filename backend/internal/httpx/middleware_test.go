package httpx

import (
	"bufio"
	"net"
	"net/http"
	"net/http/httptest"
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
