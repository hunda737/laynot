package httpx

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAllowTimeOutlastsTheServersLimits(t *testing.T) {
	srv := httptest.NewUnstartedServer(Logging(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		AllowTime(w, 10*time.Second)
		select {
		case <-r.Context().Done():
			t.Error("the request was cancelled")
		case <-time.After(600 * time.Millisecond):
		}
		_, _ = w.Write([]byte("done"))
	})))
	srv.Config.ReadTimeout, srv.Config.WriteTimeout = 200*time.Millisecond, 200*time.Millisecond
	srv.Start()
	defer srv.Close()
	res, err := http.Post(srv.URL, "text/plain", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if b, err := io.ReadAll(res.Body); err != nil || string(b) != "done" {
		t.Fatalf("%q %v", b, err)
	}
}
