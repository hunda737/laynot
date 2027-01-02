package picture

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestOnlyPublicAddressesAreOpened(t *testing.T) {
	for a, want := range map[string]bool{
		"8.8.8.8": true, "2606:4700::1111": true,
		"127.0.0.1": false, "10.1.2.3": false, "172.16.0.1": false, "192.168.1.1": false, "169.254.169.254": false,
		"0.0.0.0": false, "0.1.2.3": false, "100.64.0.1": false, "224.0.0.1": false, "255.255.255.255": false,
		"::1": false, "::": false, "fe80::1": false, "fd00::1": false, "::ffff:127.0.0.1": false, "64:ff9b::7f00:1": false, "2002:7f00:1::": false,
	} {
		if got := public(netip.MustParseAddr(a)); got != want {
			t.Errorf("%s: %v", a, got)
		}
	}
}

func TestLinksThatAreRefused(t *testing.T) {
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		switch r.URL.Path {
		case "/page":
			_, _ = w.Write([]byte("<!DOCTYPE html><html></html>"))
		case "/file":
			http.Redirect(w, r, "file:///etc/passwd", http.StatusFound)
		case "/loop":
			http.Redirect(w, r, "/loop", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	f := NewFetcher()
	says := func(link, want string) {
		t.Helper()
		if _, err := f.download(context.Background(), link); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", link, err, want)
		}
	}
	for _, l := range []string{"", "badge.png", "ftp://a.test/b.png", "https://", "https://me:pw@a.test/b.png", "https://a.test/" + strings.Repeat("a", maxLink)} {
		says(l, "full web address")
	}
	says(srv.URL+"/page", "public web address")
	says(strings.Replace(srv.URL, "127.0.0.1", "localhost", 1), "public web address") // a name that leads inside
	if hits != 0 {
		t.Fatalf("our own network was asked %d times", hits)
	}
	f.AllowLocal = true
	says(srv.URL+"/page", "web page")
	says(srv.URL+"/none", "answered 404")
	says(srv.URL+"/file", "public web address")
	says(srv.URL+"/loop", "public web address")
}
