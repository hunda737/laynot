package server

import (
	"net/http/httptest"
	"testing"

	"laynot/backend/internal/room"
)

type eventView struct {
	On      bool   `json:"on"`
	Room    *rInfo `json:"room"`
	CanJoin bool   `json:"canJoin"`
}

type adminEvent struct {
	Link   string  `json:"link"`
	On     bool    `json:"on"`
	GameID *string `json:"gameId"`
}

func TestEventRoomEndToEnd(t *testing.T) {
	const path, staff = "/v1/event-room", "/v1/admin/event-room"
	e := newEnv(t)
	e.seed()
	admin, player := e.admin(9100), e.refUser(9101, "Mulu")
	editor := e.refUser(9102, "Ed")
	e.promote(editor.User.ID, "editor")

	e.must(401, "GET", path, "", nil, nil)
	e.must(403, "GET", staff, player.tok(), nil, nil)
	e.must(200, "GET", staff, editor.tok(), nil, nil)
	e.must(403, "PUT", staff, editor.tok(), map[string]any{"gameId": nil}, nil)

	var a adminEvent
	e.must(200, "GET", staff, admin.tok(), nil, &a)
	if a.Link != "" || a.On || a.GameID != nil {
		t.Fatalf("before: %+v", a)
	}
	info := e.createRoom(admin.tok())
	var rooms struct{ Rooms []rAdminRoom }
	e.must(200, "GET", "/v1/admin/rooms", admin.tok(), nil, &rooms)
	e.must(404, "PUT", staff, admin.tok(), map[string]any{"gameId": "gone"}, nil)
	a = adminEvent{}
	e.must(200, "PUT", staff, admin.tok(), map[string]any{"gameId": rooms.Rooms[0].ID}, &a)
	if !a.On || a.GameID == nil || *a.GameID != rooms.Rooms[0].ID {
		t.Fatalf("marked: %+v", a)
	}
	var v eventView
	e.must(200, "GET", path+"?pictures=1", player.tok(), nil, &v)
	if !v.On || !v.CanJoin || v.Room == nil || v.Room.Code != info.Code {
		t.Fatalf("player: %+v", v)
	}

	// A restart closes the room. The event is still on, and the link is the same as ever.
	cfg := *e.cfg
	cfg.TGBot, cfg.TGApp = "some_bot", "play"
	deps := NewDeps(e.pool, &cfg, e.codes)
	deps.SetClock(e.now)
	e.srv = httptest.NewServer(New(e.pool, &cfg, deps))
	t.Cleanup(e.srv.Close)
	v = eventView{}
	e.must(200, "GET", path, player.tok(), nil, &v)
	if !v.On || v.Room != nil || v.CanJoin {
		t.Fatalf("after a restart: %+v", v)
	}
	a = adminEvent{}
	e.must(200, "PUT", staff, admin.tok(), map[string]any{"gameId": nil}, &a)
	if a.On || a.Link != "https://t.me/some_bot/play?startapp=e_live" {
		t.Fatalf("ended: %+v", a)
	}
	if e.roomEvents("event_marked") != 1 || e.roomEvents("event_ended") != 1 {
		t.Fatal("both are kept with who did them")
	}
}

// Raising the limit must not make rooms bigger until an admin asks for it.
func TestRoomSizeStaysFiftyUntilAnAdminRaisesIt(t *testing.T) {
	const settings = "/v1/admin/live-rooms/settings"
	e := newEnv(t)
	e.seed()
	admin := e.admin(9110)
	var s struct{ MaxPlayers, MaxAllowed int }
	e.must(200, "GET", settings, admin.tok(), nil, &s)
	if s.MaxPlayers != 50 || s.MaxAllowed != room.MaxPlayers || room.MaxPlayers != 200 {
		t.Fatalf("%+v", s)
	}
	if info := e.createRoom(admin.tok()); info.MaxPlayers != 50 {
		t.Fatalf("%+v", info)
	}
	e.must(200, "PUT", settings, admin.tok(), map[string]any{"creators": "admins", "maxPlayers": 200}, nil)
	if info := e.createRoom(admin.tok()); info.MaxPlayers != 200 {
		t.Fatalf("%+v", info)
	}
}

func TestCountdownRosterAndPingOverASocket(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host, guest, late := e.refUser(9121, "Hana"), e.refUser(9122, "Abel"), e.refUser(9123, "Sara")
	info := e.createRoom(host.tok())
	join := func(tok string) *rSocket {
		s, _, err := e.dialRoom(info.Code, "")
		if err != nil {
			t.Fatal(err)
		}
		s.send(map[string]any{"type": "join", "token": tok, "compact": true, "roster": true})
		s.state("the lobby", phaseIs("lobby", -1))
		return s
	}
	h, g := join(host.tok()), join(guest.tok())
	h.send(map[string]any{"type": "ping", "id": 3})
	h.until("pong", func(m map[string]any) bool { return m["type"] == "pong" && m["id"] == float64(3) })
	e.tickRooms() // the first two joins are told, so the next message is about the third alone
	join(late.tok())
	g.until("the new player", func(m map[string]any) bool {
		if m["type"] == "state" {
			t.Fatal("a full snapshot for a join")
		}
		set, _ := m["set"].([]any)
		return len(set) == 1 && set[0].(map[string]any)["name"] == "Sara"
	})
	h.send(map[string]any{"type": "countdown", "seconds": 30})
	g.until("the countdown", func(m map[string]any) bool { return m["type"] == "countdown" && m["startsAtServer"] != nil })
	e.advance(30e9)
	g.state("the first question", phaseIs("question", 0))
}
