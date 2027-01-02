package picture

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/httpx"
)

const (
	maxLink     = 2000
	linkTimeout = 15 * time.Second // one link, redirects and a second try included
	linkWorkers = 3                // links of one upload downloaded at a time, so a picture site isn't flooded
	linkMemory  = time.Hour
)

// Fetcher downloads pictures from web links. We keep our own copy: a link can die or change, and its address would
// tell players the answer.
type Fetcher struct {
	// AllowLocal lets a link lead to this machine or its network (tests only).
	AllowLocal bool

	client *http.Client
	mu     sync.Mutex
	known  map[string]known // links of recent uploads
}

type known struct {
	key string
	at  time.Time
}

func NewFetcher() *Fetcher {
	f := &Fetcher{known: map[string]known{}}
	// Checked on the address we really connect to, after DNS and for every redirect, so a name can't lead inside.
	dialer := &net.Dialer{Timeout: 5 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		to, err := netip.ParseAddrPort(address)
		if err != nil || !f.AllowLocal && (!public(to.Addr()) || to.Port() != 80 && to.Port() != 443) {
			return errInside
		}
		return nil
	}}
	f.client = &http.Client{
		Timeout: linkTimeout,
		// No Proxy: a proxy would make the connection for us, past the check above.
		Transport: &http.Transport{DialContext: dialer.DialContext, TLSHandshakeTimeout: 5 * time.Second, MaxIdleConnsPerHost: linkWorkers,
			IdleConnTimeout: 30 * time.Second, ForceAttemptHTTP2: true},
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if len(via) >= 5 || !IsLink(r.URL.String()) {
				return errInside
			}
			return nil
		},
	}
	return f
}

var errInside = errors.New("address not allowed")

// inside is what netip has no word for: this network, shared carrier addresses, test and reserved ranges, and IPv6
// forms that carry an IPv4 address.
var inside = func() (out []netip.Prefix) {
	for _, p := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15", "240.0.0.0/4", "64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32"} {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}()

func public(a netip.Addr) bool {
	a = a.Unmap()
	if !a.IsGlobalUnicast() || a.IsPrivate() {
		return false
	}
	for _, p := range inside {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

// IsLink reports whether s is meant as a web address and not as a key or a country code.
func IsLink(s string) bool {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "http://")
}

func badLink(msg string) error { return httpx.BadRequest("image_link_invalid", msg) }

// download returns the bytes behind a link. Save decides whether they are a picture we take.
func (f *Fetcher) download(ctx context.Context, link string) ([]byte, error) {
	u, err := url.Parse(strings.TrimSpace(link))
	if err != nil || !IsLink(link) || u.Hostname() == "" || u.User != nil || len(link) > maxLink {
		return nil, badLink("the picture link must be a full web address that starts with https://")
	}
	ctx, cancel := context.WithTimeout(ctx, linkTimeout)
	defer cancel()
	for try := 0; ; try++ {
		data, busy, err := f.get(ctx, u.String())
		if !busy || try > 0 {
			return data, err
		}
		select {
		case <-time.After(2 * time.Second):
		case <-ctx.Done():
			return nil, err
		}
	}
}

// get asks once. busy means the site wants us to slow down.
func (f *Fetcher) get(ctx context.Context, link string) (data []byte, busy bool, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, false, badLink("the picture link isn't a valid web address")
	}
	req.Header.Set("User-Agent", "quiz-picture-import/1.0")
	req.Header.Set("Accept", "image/png,image/jpeg;q=0.9")
	res, err := f.client.Do(req)
	if errors.Is(err, errInside) {
		return nil, false, badLink("that picture link isn't a public web address")
	}
	if err != nil {
		return nil, false, badLink("could not open the picture link: the site didn't answer")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		busy = res.StatusCode == http.StatusTooManyRequests || res.StatusCode == http.StatusServiceUnavailable
		if busy {
			return nil, true, badLink("the picture's site is busy: wait a minute and try again")
		}
		return nil, false, badLink(fmt.Sprintf("could not open the picture link: the site answered %d", res.StatusCode))
	}
	data, err = io.ReadAll(io.LimitReader(res.Body, MaxBytes+1))
	if err != nil {
		return nil, false, badLink("the picture didn't finish downloading: try again")
	}
	if strings.HasPrefix(http.DetectContentType(data), "text/html") || bytes.HasPrefix(bytes.TrimSpace(data), []byte("<!")) {
		return nil, false, badLink("that link opens a web page, not a picture: right-click the picture and copy the image address")
	}
	return data, false, nil
}

// SaveLink downloads a picture, keeps it like an upload and returns its key.
func (f *Fetcher) SaveLink(ctx context.Context, pool *pgxpool.Pool, userID int64, link string) (string, error) {
	data, err := f.download(ctx, link)
	if err != nil {
		return "", err
	}
	return Save(ctx, pool, userID, data)
}

// SaveLinks is SaveLink for the links of one upload, each once. It returns the key or the problem of every link. Links
// that worked are remembered for an hour, so checking a file, fixing it and importing it download each picture once.
func (f *Fetcher) SaveLinks(ctx context.Context, pool *pgxpool.Pool, userID int64, links []string) (map[string]string, map[string]error) {
	keys, problems := map[string]string{}, map[string]error{}
	var todo []string
	seen := map[string]bool{}
	f.mu.Lock()
	for l, k := range f.known {
		if time.Since(k.at) > linkMemory {
			delete(f.known, l)
		}
	}
	for _, l := range links {
		if k, ok := f.known[l]; ok {
			keys[l] = k.key
		} else if !seen[l] {
			seen[l] = true
			todo = append(todo, l)
		}
	}
	f.mu.Unlock()

	next := make(chan string)
	var wg sync.WaitGroup
	for range min(linkWorkers, len(todo)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for l := range next {
				var key string
				err := ctx.Err()
				if err == nil {
					key, err = f.SaveLink(ctx, pool, userID, l)
				}
				if ctx.Err() != nil && err != nil {
					err = badLink("there was no time left to download this picture: choose the file again to go on from here")
				}
				f.mu.Lock()
				if err != nil {
					problems[l] = err
				} else {
					keys[l], f.known[l] = key, known{key, time.Now()}
				}
				f.mu.Unlock()
			}
		}()
	}
	for _, l := range todo {
		next <- l
	}
	close(next)
	wg.Wait()
	return keys, problems
}
