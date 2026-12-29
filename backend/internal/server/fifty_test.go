package server

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"laynot/backend/internal/room"
)

// An event: fifty players on one Wi-Fi arrive at the same moment and play a game, with the request limits a
// real server starts with.
func TestFiftyPlayersBehindOneAddress(t *testing.T) {
	e := newEnv(t)
	e.seed()
	host := e.admin(9000)
	tokens := []string{host.tok()}
	for i := int64(1); i < room.DefaultMaxPlayers; i++ {
		tokens = append(tokens, e.telegramLogin(9000+i, "Guest").AccessToken)
	}
	cfg := *e.cfg
	cfg.RateLimit = 20
	e.srv = httptest.NewServer(New(e.pool, &cfg, e.deps))
	t.Cleanup(e.srv.Close)

	info := e.createRoom(tokens[0])
	sockets := make([]*rSocket, len(tokens))
	var wg sync.WaitGroup
	for i, tok := range tokens {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req, _ := http.NewRequest("GET", e.srv.URL+"/v1/rooms/"+info.Code, nil)
			req.Header.Set("Authorization", "Bearer "+tok)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Errorf("player %d: %v", i, err)
				return
			}
			_ = res.Body.Close()
			if res.StatusCode != http.StatusOK {
				t.Errorf("player %d lookup: %d", i, res.StatusCode)
			}
			s, res2, err := e.dialRoom(info.Code, "")
			if err != nil {
				t.Errorf("player %d socket: %v %v", i, err, res2)
				return
			}
			s.send(map[string]any{"type": "join", "token": tok, "compact": i%2 == 0})
			sockets[i] = s
		}()
	}
	wg.Wait()
	if t.Failed() {
		return
	}
	players := func(m map[string]any) int { p, _ := m["players"].([]any); return len(p) }
	sockets[0].state("a full lobby", func(m map[string]any) bool { return players(m) == room.DefaultMaxPlayers })
	sockets[0].send(map[string]any{"type": "start"})
	for i, s := range sockets {
		s.state("the first question", phaseIs("question", 0))
		sockets[i].send(map[string]any{"type": "answer", "index": 0, "pick": 0, "clientMs": 500})
	}
	for _, s := range sockets {
		s.state("the reveal", phaseIs("reveal", 0))
	}
}
