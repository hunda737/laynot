package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"laynot/backend/internal/room"
)

// --- helpers ---------------------------------------------------------------------------------

type rInfo struct {
	Code       string `json:"code"`
	HostName   string `json:"hostName"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
	Phase      string `json:"phase"`
}

type rAdminRoom struct {
	ID       string  `json:"id"`
	Code     string  `json:"code"`
	HostID   int64   `json:"hostId"`
	HostName *string `json:"hostName"`
	Phase    string  `json:"phase"`
	Players  int     `json:"players"`
}

type rAdminDetail struct {
	Room    rAdminRoom `json:"room"`
	Players []struct {
		UserID    int64 `json:"userId"`
		Host      bool  `json:"host"`
		Connected bool  `json:"connected"`
	} `json:"players"`
}

// rSocket is a player's WebSocket: a reader goroutine decodes every message onto a channel.
type rSocket struct {
	t    *testing.T
	ws   *websocket.Conn
	in   chan map[string]any
	dead chan struct{}
}

func (e *env) dialRoom(code, origin string) (*rSocket, *http.Response, error) {
	e.t.Helper()
	url := "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/v1/rooms/" + code + "/live"
	opts := &websocket.DialOptions{}
	if origin != "" {
		opts.HTTPHeader = http.Header{"Origin": {origin}}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, res, err := websocket.Dial(ctx, url, opts)
	if err != nil {
		return nil, res, err
	}
	return e.readRoom(ws), res, nil
}

// readRoom collects what a player's socket is sent.
func (e *env) readRoom(ws *websocket.Conn) *rSocket {
	s := &rSocket{t: e.t, ws: ws, in: make(chan map[string]any, 256), dead: make(chan struct{})}
	go func() {
		defer close(s.dead)
		for {
			_, data, err := ws.Read(context.Background())
			if err != nil {
				return
			}
			var m map[string]any
			_ = json.Unmarshal(data, &m)
			s.in <- m
		}
	}()
	e.t.Cleanup(func() { _ = ws.CloseNow() })
	return s
}

func (s *rSocket) send(m map[string]any) {
	s.t.Helper()
	b, _ := json.Marshal(m)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := s.ws.Write(ctx, websocket.MessageText, b); err != nil {
		s.t.Fatalf("send: %v", err)
	}
}

// until reads messages until one satisfies ok, or fails after a few seconds.
func (s *rSocket) until(what string, ok func(m map[string]any) bool) map[string]any {
	s.t.Helper()
	timeout := time.After(5 * time.Second)
	for {
		select {
		case m := <-s.in:
			if ok(m) {
				return m
			}
		case <-timeout:
			s.t.Fatalf("timed out waiting for %s", what)
		}
	}
}

func (s *rSocket) state(what string, ok func(m map[string]any) bool) map[string]any {
	s.t.Helper()
	return s.until(what, func(m map[string]any) bool { return m["type"] == "state" && ok(m) })
}

func phaseIs(phase string, index int) func(map[string]any) bool {
	return func(m map[string]any) bool { return m["phase"] == phase && int(m["index"].(float64)) == index }
}

func (s *rSocket) isClosed() bool {
	select {
	case <-s.dead:
		return true
	case <-time.After(3 * time.Second):
		return false
	}
}

// joined dials a room and joins it with the player's token.
func (e *env) joinRoom(code, token string) *rSocket {
	e.t.Helper()
	s, _, err := e.dialRoom(code, "")
	if err != nil {
		e.t.Fatal(err)
	}
	s.send(map[string]any{"type": "join", "token": token})
	return s
}

// openRooms lets every player open a room, as these tests of the game itself need.
func (e *env) openRooms() {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO settings (key, value) VALUES ('live_creators', '"everyone"')`); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) createRoom(tok string) rInfo {
	e.t.Helper()
	var info rInfo
	e.must(201, "POST", "/v1/rooms", tok, map[string]any{}, &info)
	return info
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func (e *env) tickRooms() { e.deps.Rooms.Tick(context.Background()) }

func (e *env) roomEvents(action string) (n int) {
	e.t.Helper()
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM room_events WHERE action = $1`, action).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// --- REST ------------------------------------------------------------------------------------

func TestRoomAuthRequired(t *testing.T) {
	e := newEnv(t)
	for _, r := range [][2]string{
		{"POST", "/v1/rooms"}, {"GET", "/v1/rooms/1234"},
		{"GET", "/v1/admin/rooms"}, {"GET", "/v1/admin/rooms/x"},
		{"POST", "/v1/admin/rooms/x/close"}, {"POST", "/v1/admin/rooms/x/players/1/kick"},
	} {
		e.must(401, r[0], r[1], "", map[string]any{}, nil)
	}
	p := e.refUser(7001, "Plain")
	for _, r := range [][2]string{
		{"GET", "/v1/admin/rooms"}, {"GET", "/v1/admin/rooms/x"},
		{"POST", "/v1/admin/rooms/x/close"}, {"POST", "/v1/admin/rooms/x/players/1/kick"},
	} {
		e.must(403, r[0], r[1], p.tok(), map[string]any{"note": "x"}, nil)
	}
}

func TestRoomCreateAndLookup(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host := e.refUser(7101, "Hana")
	guest := e.refUser(7102, "Mulu")

	info := e.createRoom(host.tok())
	if len(info.Code) != 4 || info.Players != 1 || info.MaxPlayers != room.DefaultMaxPlayers || info.Phase != "lobby" || info.HostName != "Hana" {
		t.Fatalf("created: %+v", info)
	}
	var seen rInfo
	e.must(200, "GET", "/v1/rooms/"+info.Code, guest.tok(), nil, &seen)
	if seen.Code != info.Code || seen.Players != 1 {
		t.Fatalf("lookup: %+v", seen)
	}
	var eb apiErr
	e.must(404, "GET", "/v1/rooms/0000", guest.tok(), nil, &eb)
	if eb.Error.Code != "room_not_found" {
		t.Fatalf("%+v", eb)
	}

	// Three rooms at a time, then a clear refusal.
	e.createRoom(host.tok())
	e.createRoom(host.tok())
	eb = apiErr{}
	e.must(409, "POST", "/v1/rooms", host.tok(), map[string]any{}, &eb)
	if eb.Error.Code != "room_limit" {
		t.Fatalf("%+v", eb)
	}
}

// --- The socket ------------------------------------------------------------------------------

func TestRoomSocketRefusals(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host := e.refUser(7201, "Hana")
	info := e.createRoom(host.tok())

	// A browser page on another origin can't open the socket.
	if _, res, err := e.dialRoom(info.Code, "http://evil.example"); err == nil {
		t.Fatal("a foreign origin should be refused")
	} else if res == nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("origin: %v %v", res, err)
	}

	// A bad token gets an error and a hang-up.
	s, _, err := e.dialRoom(info.Code, "")
	if err != nil {
		t.Fatal(err)
	}
	s.send(map[string]any{"type": "join", "token": "nonsense"})
	if m := s.until("an error", func(m map[string]any) bool { return m["type"] == "error" }); m["code"] != "unauthorized" {
		t.Fatalf("%v", m)
	}
	if !s.isClosed() {
		t.Fatal("the connection should be closed")
	}

	// The first message must be join.
	s, _, _ = e.dialRoom(info.Code, "")
	s.send(map[string]any{"type": "start"})
	if m := s.until("an error", func(m map[string]any) bool { return m["type"] == "error" }); m["code"] != "bad_message" {
		t.Fatalf("%v", m)
	}
	if !s.isClosed() {
		t.Fatal("the connection should be closed")
	}

	// An unknown room.
	s = e.joinRoom("0000", host.tok())
	if m := s.until("an error", func(m map[string]any) bool { return m["type"] == "error" }); m["code"] != "room_not_found" {
		t.Fatalf("%v", m)
	}
	if !s.isClosed() {
		t.Fatal("the connection should be closed")
	}
}

func TestRoomFullGameOverWebSockets(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host := e.refUser(7301, "Hana")
	guest := e.refUser(7302, "Mulu")
	info := e.createRoom(host.tok())

	hs := e.joinRoom(info.Code, host.tok())
	lobby := hs.state("the lobby", phaseIs("lobby", -1))
	if lobby["you"] == "" || lobby["hostId"] != lobby["you"] {
		t.Fatalf("host's lobby: %v", lobby)
	}
	gs := e.joinRoom(info.Code, guest.tok())
	gs.state("the guest's lobby", phaseIs("lobby", -1))
	hs.state("the host seeing two players", func(m map[string]any) bool { return len(m["players"].([]any)) == 2 })

	// Players are named to each other by their referral codes, never their ids.
	if you, _ := lobby["you"].(string); you != host.code() {
		t.Fatalf("player id %q is not the referral code %q", you, host.code())
	}

	gs.send(map[string]any{"type": "start"})
	if m := gs.until("not_host", func(m map[string]any) bool { return m["type"] == "error" }); m["code"] != "not_host" {
		t.Fatalf("%v", m)
	}
	hs.send(map[string]any{"type": "start"})

	// Seven questions. The guest answers first, the host second, both straight away so the question
	// ends early; then the clock is moved past the reveal.
	for q := 0; q < 7; q++ {
		st := hs.state("a question", phaseIs("question", q))
		if st["question"] == nil || st["endsAtServer"] == nil {
			t.Fatalf("question %d: %v", q, st)
		}
		gs.state("the guest's question", phaseIs("question", q))
		for _, s := range []*rSocket{gs, hs} {
			s.send(map[string]any{"type": "answer", "index": q, "pick": 0, "clientMs": 500})
		}
		hs.state("the reveal", phaseIs("reveal", q))
		e.advance(8 * time.Second)
		e.tickRooms()
	}

	final := hs.state("the final", phaseIs("final", 6))
	gfinal := gs.state("the guest's final", phaseIs("final", 6))
	hostCoins, guestCoins := int(final["coins"].(float64)), int(gfinal["coins"].(float64))
	if hostCoins+guestCoins < 25 {
		t.Fatalf("someone must have won the 25 coin bonus: %d + %d", hostCoins, guestCoins)
	}

	// The coins reached the wallets, once, under the game id.
	e.tickRooms()
	for _, p := range []struct {
		u     *refUser
		coins int
	}{{host, hostCoins}, {guest, guestCoins}} {
		rows, coins, _ := e.ledger(p.u.User.ID, "room")
		if coins != p.coins || (p.coins > 0 && rows != 1) || (p.coins == 0 && rows != 0) {
			t.Fatalf("user %d: ledger %d rows %d coins, want %d coins", p.u.User.ID, rows, coins, p.coins)
		}
	}
	e.tickRooms()
	e.tickRooms()
	if rows, coins, _ := e.ledger(host.User.ID, "room"); coins != hostCoins || rows > 1 {
		t.Fatalf("paid again: %d rows %d coins", rows, coins)
	}

	// A dropped player comes back to the result.
	_ = gs.ws.CloseNow()
	back := e.joinRoom(info.Code, guest.tok())
	if m := back.state("the guest's resumed final", phaseIs("final", 6)); int(m["coins"].(float64)) != guestCoins {
		t.Fatalf("resumed: %v", m)
	}

	// The room closes by itself two minutes after the final.
	e.advance(2*time.Minute + time.Second)
	e.tickRooms()
	if m := back.until("closed", func(m map[string]any) bool { return m["type"] == "closed" }); m["reason"] != "expired" {
		t.Fatalf("%v", m)
	}
	e.must(410, "GET", "/v1/rooms/"+info.Code, host.tok(), nil, nil)
}

func TestRoomPrivateUntilReveal(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host := e.refUser(7401, "Hana")
	guest := e.refUser(7402, "Mulu")
	info := e.createRoom(host.tok())
	hs := e.joinRoom(info.Code, host.tok())
	gs := e.joinRoom(info.Code, guest.tok())
	hs.state("two players", func(m map[string]any) bool { return len(m["players"].([]any)) == 2 })
	hs.send(map[string]any{"type": "start"})
	hs.state("question", phaseIs("question", 0))

	hs.send(map[string]any{"type": "answer", "index": 0, "pick": 1, "clientMs": 100})
	m := gs.state("the guest seeing that the host answered", func(m map[string]any) bool {
		for _, p := range m["players"].([]any) {
			if p.(map[string]any)["answered"] == true {
				return true
			}
		}
		return false
	})
	if m["picks"] != nil || m["standings"] != nil || m["coins"] != nil {
		t.Fatalf("a watcher learns only that someone answered: %v", m)
	}
	if y := m["yours"].([]any); len(y) != 1 || y[0] != nil {
		t.Fatalf("and nothing of their pick: %v", y)
	}
}

// --- Staff -----------------------------------------------------------------------------------

func TestRoomAdmin(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host := e.refUser(7501, "Hana")
	guest := e.refUser(7502, "Mulu")
	admin := e.admin(7503)
	editor := e.telegramLogin(7504, "Editor")
	e.promote(editor.User.ID, "editor")

	info := e.createRoom(host.tok())
	hs := e.joinRoom(info.Code, host.tok())
	gs := e.joinRoom(info.Code, guest.tok())
	hs.state("two players", func(m map[string]any) bool { return len(m["players"].([]any)) == 2 })

	var list struct {
		Rooms []rAdminRoom `json:"rooms"`
	}
	e.must(200, "GET", "/v1/admin/rooms", editor.AccessToken, nil, &list) // editors can look
	if len(list.Rooms) != 1 || list.Rooms[0].Code != info.Code || list.Rooms[0].HostID != host.User.ID || list.Rooms[0].Players != 2 {
		t.Fatalf("list: %+v", list.Rooms)
	}
	id := list.Rooms[0].ID
	var d rAdminDetail
	e.must(200, "GET", "/v1/admin/rooms/"+id, editor.AccessToken, nil, &d)
	if len(d.Players) != 2 || !d.Players[0].Host || !d.Players[1].Connected {
		t.Fatalf("detail: %+v", d)
	}

	// Editors can't change anything, and a note is required.
	e.must(403, "POST", "/v1/admin/rooms/"+id+"/players/"+itoa(guest.User.ID)+"/kick", editor.AccessToken, map[string]any{"note": "x"}, nil)
	e.must(403, "POST", "/v1/admin/rooms/"+id+"/close", editor.AccessToken, map[string]any{"note": "x"}, nil)
	var eb apiErr
	e.must(400, "POST", "/v1/admin/rooms/"+id+"/players/"+itoa(guest.User.ID)+"/kick", admin.tok(), map[string]any{"note": "  "}, &eb)
	if eb.Error.Code != "note_invalid" {
		t.Fatalf("%+v", eb)
	}

	// The host can't be removed, and strangers aren't in the room.
	eb = apiErr{}
	e.must(409, "POST", "/v1/admin/rooms/"+id+"/players/"+itoa(host.User.ID)+"/kick", admin.tok(), map[string]any{"note": "no"}, &eb)
	if eb.Error.Code != "host_cannot_be_removed" {
		t.Fatalf("%+v", eb)
	}
	eb = apiErr{}
	e.must(404, "POST", "/v1/admin/rooms/"+id+"/players/999999/kick", admin.tok(), map[string]any{"note": "no"}, &eb)
	if eb.Error.Code != "room_player_not_found" {
		t.Fatalf("%+v", eb)
	}

	// Kick the guest: told, hung up on, barred, and audited.
	e.must(200, "POST", "/v1/admin/rooms/"+id+"/players/"+itoa(guest.User.ID)+"/kick", admin.tok(), map[string]any{"note": "abusive name"}, &d)
	if len(d.Players) != 1 {
		t.Fatalf("after kick: %+v", d)
	}
	if m := gs.until("kicked", func(m map[string]any) bool { return m["type"] == "kicked" }); m["by"] != "admin" {
		t.Fatalf("%v", m)
	}
	eb = apiErr{}
	e.must(409, "GET", "/v1/rooms/"+info.Code, guest.tok(), nil, &eb)
	if eb.Error.Code != "kicked" {
		t.Fatalf("%+v", eb)
	}
	if e.roomEvents("kicked") != 1 {
		t.Fatal("the kick should be audited")
	}

	// Close the room: everyone is told, nothing is paid, and it is audited.
	e.must(204, "POST", "/v1/admin/rooms/"+id+"/close", admin.tok(), map[string]any{"note": "testing"}, nil)
	if m := hs.until("closed", func(m map[string]any) bool { return m["type"] == "closed" }); m["reason"] != "admin" {
		t.Fatalf("%v", m)
	}
	e.must(404, "GET", "/v1/admin/rooms/"+id, admin.tok(), nil, nil)
	e.must(404, "POST", "/v1/admin/rooms/"+id+"/close", admin.tok(), map[string]any{"note": "again"}, nil)
	e.must(410, "GET", "/v1/rooms/"+info.Code, host.tok(), nil, nil)
	if e.roomEvents("closed") != 1 {
		t.Fatal("the close should be audited")
	}
	if rows, _, _ := e.ledger(host.User.ID, "room"); rows != 0 {
		t.Fatal("a closed room pays nothing")
	}
}
