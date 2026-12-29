//go:build load

package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// A room filled one player at a time, then a whole game with everyone answering at the same moment, over real
// WebSockets. Not part of the normal run:
//
//	go test -tags load -run TestLoad -v -count=1 ./internal/server
//
// LOAD_PLAYERS (200) and LOAD_APP (new, or old for the copies in use before "players" messages) change it.
// GOMAXPROCS=1 runs the server and every simulated phone on one core.
func TestLoad(t *testing.T) {
	n := 200
	if v, err := strconv.Atoi(os.Getenv("LOAD_PLAYERS")); err == nil {
		n = v
	}
	old := os.Getenv("LOAD_APP") == "old"
	e := newEnv(t)
	e.advance(time.Until(e.now()) * -1) // sign in on the real clock, which the game runs on
	e.deps.SetClock(time.Now)
	e.seed()
	host := e.admin(20_000)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO settings (key, value) VALUES ('live_max_players', '200')`); err != nil {
		t.Fatal(err)
	}
	tokens := []string{host.tok()}
	for i := 1; i < n; i++ {
		data := e.telegramLogin(20_000+int64(i), "Guest "+strconv.Itoa(i))
		tokens = append(tokens, data.AccessToken)
	}
	cfg := *e.cfg
	cfg.RateLimit = 20
	e.srv = httptest.NewServer(New(e.pool, &cfg, e.deps))
	t.Cleanup(e.srv.Close)
	info := e.createRoom(tokens[0])

	phones := make([]*phone, n)
	refused := 0
	for i, tok := range tokens {
		p, err := e.dialPhone(info.Code, tok, old)
		if err != nil {
			refused++
			t.Errorf("player %d: %v", i, err)
			continue
		}
		phones[i] = p
		e.tickRooms() // one join a tick, the most lobby data a slow fill can cause
	}
	if t.Failed() {
		return
	}
	time.Sleep(time.Second)
	lobby := sizes(phones)
	for _, p := range phones {
		p.bytes.Store(0)
	}

	phones[0].write(map[string]any{"type": "start"})
	const questions = 7
	var waits []time.Duration
	for q := range questions {
		for _, p := range phones {
			p.await(t, fmt.Sprintf("question/%d", q))
		}
		fire := make(chan struct{})
		var wg sync.WaitGroup
		took := make([]time.Duration, n)
		for i, p := range phones {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-fire
				sent := time.Now()
				p.write(map[string]any{"type": "answer", "index": q, "pick": i % 4, "clientMs": 1000})
				took[i] = p.await(t, fmt.Sprintf("reveal/%d", q)).Sub(sent)
			}()
		}
		close(fire)
		wg.Wait()
		waits = append(waits, took...)
	}
	for _, p := range phones {
		p.await(t, fmt.Sprintf("final/%d", questions-1))
	}
	game := sizes(phones)
	dropped := 0
	for _, p := range phones {
		if p.gone.Load() {
			dropped++
		}
	}
	for range 300 {
		if e.deps.Rooms.Owed() == 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	var owedTo, paid int
	for _, p := range phones {
		if p.coins.Load() > 0 {
			owedTo++
		}
	}
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM wallet_ledger WHERE kind = 'room'`).Scan(&paid); err != nil {
		t.Fatal(err)
	}
	slices.Sort(waits)
	mb := func(b int64) string { return fmt.Sprintf("%.3f MB", float64(b)/1e6) }
	t.Logf("players %d, app %s, cores %d", n, map[bool]string{true: "old", false: "new"}[old], runtime.GOMAXPROCS(0))
	t.Logf("wait for the result: slowest %v, median %v", waits[len(waits)-1].Round(time.Millisecond), waits[len(waits)/2].Round(time.Millisecond))
	t.Logf("lobby data: first player %s, middle %s, last %s", mb(lobby[0]), mb(lobby[n/2]), mb(lobby[n-1]))
	t.Logf("game data: most %s, middle %s", mb(slices.Max(game)), mb(game[n/2]))
	t.Logf("refused %d, dropped %d, owed coins %d, paid %d", refused, dropped, owedTo, paid)
	if refused+dropped != 0 || owedTo != paid || paid == 0 {
		t.Fail()
	}
}

type phone struct {
	ws    *websocket.Conn
	bytes atomic.Int64
	coins atomic.Int64
	gone  atomic.Bool
	mu    sync.Mutex
	seen  map[string]chan time.Time // when each phase first arrived
}

func (p *phone) phase(name string) chan time.Time {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.seen[name] == nil {
		p.seen[name] = make(chan time.Time, 1)
	}
	return p.seen[name]
}

func (p *phone) await(t *testing.T, name string) time.Time {
	select {
	case at := <-p.phase(name):
		return at
	case <-time.After(30 * time.Second):
		t.Errorf("timed out waiting for %s", name)
		return time.Now()
	}
}

func (p *phone) write(m map[string]any) {
	b, _ := json.Marshal(m)
	_ = p.ws.Write(context.Background(), websocket.MessageText, b)
}

func (e *env) dialPhone(code, token string, old bool) (*phone, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/v1/rooms/"+code+"/live?pictures=1", nil)
	if err != nil {
		return nil, err
	}
	ws.SetReadLimit(1 << 20)
	p := &phone{ws: ws, seen: map[string]chan time.Time{}}
	e.t.Cleanup(func() { _ = ws.CloseNow() })
	go func() {
		phase := ""
		for {
			_, data, err := ws.Read(context.Background())
			at := time.Now()
			if err != nil {
				p.gone.Store(true)
				return
			}
			p.bytes.Add(int64(len(data)))
			var m struct {
				Type, Phase string
				Index       int
				Coins       *int64
			}
			_ = json.Unmarshal(data, &m)
			if now := fmt.Sprintf("%s/%d", m.Phase, m.Index); m.Type == "state" && now != phase {
				phase = now
				p.phase(now) <- at
			}
			if m.Coins != nil {
				p.coins.Store(*m.Coins)
			}
		}
	}()
	p.write(map[string]any{"type": "join", "token": token, "compact": true, "roster": !old, "instance": token[len(token)-8:]})
	select {
	case <-p.phase("lobby/-1"):
		return p, nil
	case <-time.After(10 * time.Second):
		return nil, fmt.Errorf("no answer to join")
	}
}

func sizes(phones []*phone) []int64 {
	out := make([]int64, len(phones))
	for i, p := range phones {
		out[i] = p.bytes.Load()
	}
	return out
}
