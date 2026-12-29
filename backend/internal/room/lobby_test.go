package room

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"
)

func seconds(n int) ClientMessage { return ClientMessage{Type: "countdown", Seconds: &n} }

// joinRoster joins as the current app does; joinCompact as the copies in use before it did.
func (k *kit) joinRoster(code string, id int64) *fakeConn {
	k.t.Helper()
	who, c := k.identity(id), &fakeConn{}
	who.Roster = true
	if !k.h.Attach(code, who, c, true) {
		k.t.Fatalf("player %d refused: %v", id, c.last(""))
	}
	return c
}

func (k *kit) joinCompact(code string, id int64) *fakeConn {
	k.t.Helper()
	c := &fakeConn{}
	if !k.h.Attach(code, k.identity(id), c, true) {
		k.t.Fatalf("player %d refused: %v", id, c.last(""))
	}
	return c
}

// roster applies a phone's messages the way the app does, and gives the player list it ends up with.
func (c *fakeConn) roster(t *testing.T) []PlayerView {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	var list []PlayerView
	for _, b := range c.msgs {
		var kind struct{ Type string }
		_ = json.Unmarshal(b, &kind)
		switch kind.Type {
		case "state":
			var s Snapshot
			if err := json.Unmarshal(b, &s); err != nil {
				t.Fatal(err)
			}
			list = s.Players
		case "answered":
			var m struct{ IDs []string }
			_ = json.Unmarshal(b, &m)
			for i := range list {
				list[i].Answered = list[i].Answered || slices.Contains(m.IDs, list[i].ID)
			}
		case "players":
			var m PlayersMessage
			if err := json.Unmarshal(b, &m); err != nil {
				t.Fatal(err)
			}
			list = slices.DeleteFunc(list, func(p PlayerView) bool { return slices.Contains(m.Left, p.ID) })
			for _, p := range m.Set {
				if i := slices.IndexFunc(list, func(q PlayerView) bool { return q.ID == p.ID }); i >= 0 {
					list[i] = p
				} else {
					list = append(list, p)
				}
			}
		}
	}
	return list
}

func TestAJoinSendsOnlyTheNewPlayerToPhonesThatUnderstandIt(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	current := k.joinRoster(code, 2)
	older := k.joinCompact(code, 3)
	oldest := k.join(code, 4)
	k.flush()
	for _, c := range []*fakeConn{current, older, oldest} {
		c.clear()
	}

	joiner := k.joinRoster(code, 5)
	if s := joiner.state(t); len(s.Players) != 5 {
		t.Fatalf("joining is answered with the full list: %+v", s.Players)
	}
	k.flush()
	got := current.all()
	if len(got) != 1 || got[0]["type"] != "players" || len(got[0]["set"].([]any)) != 1 || len(got[0]["left"].([]any)) != 0 {
		t.Fatalf("only the new player: %v", got)
	}
	for name, c := range map[string]*fakeConn{"compact": older, "oldest": oldest} {
		if all := c.all(); len(all) != 1 || all[0]["type"] != "state" || len(c.state(t).Players) != 5 {
			t.Fatalf("%s app must keep getting the full snapshot: %v", name, all)
		}
	}

	// Coming back after a drop is one full snapshot too.
	k.h.Detach(code, 2, current)
	if again := k.joinRoster(code, 2); len(again.state(t).Players) != 5 {
		t.Fatal("a reconnecting phone gets the full list")
	}
}

func TestPlayerChangesAddUpToTheFullList(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	watcher := k.joinRoster(code, 2)
	same := func(step string) {
		t.Helper()
		k.flush()
		want := k.h.rooms[code].snapshot(k.h.rooms[code].players[2], k.clock).Players
		if got := watcher.roster(t); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("%s:\n got %v\nwant %v", step, got, want)
		}
	}
	c3, c4 := k.join(code, 3), k.join(code, 4)
	same("two joins")
	k.h.Detach(code, 3, c3)
	same("a drop")
	c3 = k.join(code, 3)
	same("back")
	k.send(code, 4, c4, ClientMessage{Type: "leave"})
	same("a leave")
	k.send(code, 3, c3, ClientMessage{Type: "leave"})
	k.join(code, 3)
	same("left and came back within one tick")
	k.send(code, 1, host, ClientMessage{Type: "kick", PlayerID: "p3"})
	same("a kick")
	k.join(code, 5)
	k.join(code, 6)
	k.send(code, 1, host, ClientMessage{Type: "start"})
	same("the start")
	n := len(watcher.all())
	k.answer(code, 6, k.h.rooms[code].players[6].conn.(*fakeConn), 0, 0, 100)
	k.h.Detach(code, 5, k.h.rooms[code].players[5].conn)
	k.flush()
	for _, m := range watcher.all()[n:] {
		if m["type"] == "state" {
			t.Fatal("a drop during a question must not send the full list")
		}
	}
	same("a drop and an answer in one tick")
}

func TestARoomHoldsTwoHundred(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	for id := int64(2); id <= 200; id++ {
		k.joinRoster(code, id)
	}
	if c, ok := k.tryJoin(code, 201); ok || c.errorCode() != ErrFull {
		t.Fatalf("player 201: %v", c.last(""))
	}
}

func TestCountdownStartsTheGameOnTheServersClock(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	guest, old := k.joinRoster(code, 2), k.join(code, 3)
	if guest.state(t).StartsAtServer != nil {
		t.Fatal("no countdown until the host sets one")
	}
	k.flush()
	guest.clear()
	k.send(code, 1, host, seconds(60))
	k.flush()
	want := k.clock.Add(time.Minute).UnixMilli()
	if m := guest.last(""); len(guest.all()) != 1 || m["type"] != "countdown" || int64(m["startsAtServer"].(float64)) != want || int64(m["serverNow"].(float64)) != k.clock.UnixMilli() {
		t.Fatalf("countdown: %v", guest.all())
	}
	if s := old.state(t); s.StartsAtServer == nil || *s.StartsAtServer != want || s.EndsAtServer != nil {
		t.Fatalf("an older app gets a snapshot, with endsAtServer still empty: %+v", s)
	}
	if late := k.joinRoster(code, 4).state(t); late.StartsAtServer == nil || *late.StartsAtServer != want {
		t.Fatal("someone who joins later sees it too")
	}
	k.h.Detach(code, 1, host) // the host's phone dropping doesn't stop it

	k.advance(59 * time.Second)
	if s := k.h.rooms[code]; s.phase != PhaseLobby {
		t.Fatal("started early")
	}
	k.advance(time.Second)
	for _, c := range []*fakeConn{guest, old} {
		if s := c.state(t); s.Phase != PhaseQuestion || s.Index != 0 || s.StartedAtServer != k.clock.UnixMilli() || s.StartsAtServer != nil {
			t.Fatalf("after zero: %+v", s)
		}
	}
}

func TestCountdownWithNobodyElseIsClearedAndTheHostIsTold(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	host := k.joinRoster(code, 1)
	k.send(code, 1, host, seconds(10))
	k.flush()
	host.clear()
	k.advance(10 * time.Second)
	got := host.all()
	if len(got) != 2 || got[0]["code"] != ErrNeedPlayers || got[1]["type"] != "countdown" || got[1]["startsAtServer"] != nil {
		t.Fatalf("at zero: %v", got)
	}
	k.join(code, 2)
	k.advance(time.Hour / 4)
	if k.h.rooms[code].phase != PhaseLobby {
		t.Fatal("it must not start later by itself")
	}
}

func TestCountdownRules(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	guest := k.join(code, 2)
	k.send(code, 2, guest, seconds(60))
	if guest.errorCode() != ErrNotHost {
		t.Fatalf("a guest: %v", guest.last(""))
	}
	for _, n := range []int{-1, MinCountdown - 1, MaxCountdown + 1} {
		k.send(code, 1, host, seconds(n))
		if host.errorCode() != ErrBadMessage {
			t.Fatalf("%d seconds: %v", n, host.last(""))
		}
	}
	k.send(code, 1, host, ClientMessage{Type: "countdown"})
	if host.errorCode() != ErrBadMessage {
		t.Fatal("no seconds")
	}
	k.send(code, 1, host, seconds(30))
	k.send(code, 1, host, seconds(0))
	k.advance(time.Minute)
	if s := guest.state(t); s.Phase != PhaseLobby || s.StartsAtServer != nil {
		t.Fatalf("cancelled: %+v", s)
	}
	k.send(code, 1, host, seconds(30))
	k.send(code, 1, host, ClientMessage{Type: "start"})
	at := k.h.rooms[code].phaseStart
	k.advance(time.Second)
	if r := k.h.rooms[code]; r.index != 0 || r.phaseStart != at {
		t.Fatal("the host can start sooner")
	}
}

func TestPingIsAnsweredWithTheServersClock(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	host.clear()
	k.send(code, 1, host, ClientMessage{Type: "ping", ID: 7})
	if m := host.last(""); m["type"] != "pong" || m["id"] != float64(7) || int64(m["serverNow"].(float64)) != k.clock.UnixMilli() {
		t.Fatalf("pong: %v", m)
	}
}

func (k *kit) gameID(code string) string { return k.h.rooms[code].id }

func TestEventRoomJoinability(t *testing.T) {
	k := newKit(t)
	if v := k.h.Event(9); v.On || v.Room != nil || v.CanJoin {
		t.Fatalf("no event: %+v", v)
	}
	info, _ := k.h.Create(context.Background(), 1, CreateOptions{MaxPlayers: 2})
	host := k.join(info.Code, 1)
	if k.h.MarkEvent("no-such") || !k.h.MarkEvent(k.gameID(info.Code)) {
		t.Fatal("marking")
	}
	if v := k.h.Event(9); !v.On || !v.CanJoin || v.Room.Code != info.Code {
		t.Fatalf("open: %+v", v)
	}
	k.join(info.Code, 2)
	if v := k.h.Event(9); v.CanJoin || v.Room.Players != 2 {
		t.Fatalf("full: %+v", v)
	}
	if v := k.h.Event(2); !v.CanJoin {
		t.Fatal("someone already in can go back")
	}
	k.send(info.Code, 1, host, ClientMessage{Type: "start"})
	if v := k.h.Event(9); v.CanJoin || v.Room.Phase != PhaseQuestion {
		t.Fatalf("started: %+v", v)
	}
	k.finish(info.Code)
	if v := k.h.Event(2); v.CanJoin {
		t.Fatal("a finished game is not one to join, even for its players")
	}
	if k.h.MarkEvent(k.gameID(info.Code)) {
		t.Fatal("a finished game can't be marked")
	}
	k.advance(FinalLinger)
	if v := k.h.Event(9); !v.On || v.Room != nil {
		t.Fatalf("closed, but the event goes on: %+v", v)
	}
	k.h.EndEvent()
	if k.h.Event(9).On {
		t.Fatal("ended")
	}
}

// finish lets a started game run out.
func (k *kit) finish(code string) {
	k.t.Helper()
	for range 2 * MaxQuestions {
		if k.h.rooms[code].phase == PhaseFinal {
			return
		}
		k.advance(unansweredMs * time.Millisecond)
	}
	k.t.Fatal("the game never ended")
}

func TestSomeoneRemovedIsNotSentBack(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	k.join(code, 2)
	k.h.MarkEvent(k.gameID(code))
	k.send(code, 1, host, ClientMessage{Type: "kick", PlayerID: "p2"})
	if k.h.Event(2).CanJoin || !k.h.Event(3).CanJoin {
		t.Fatal("only the one removed is kept out")
	}
}

func TestPlayAgainCarriesTheEventOver(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	k.join(code, 2)
	k.h.MarkEvent(k.gameID(code))
	event := func() string {
		if v := k.h.Event(9); v.Room != nil {
			return v.Room.Code
		}
		return ""
	}

	side, _ := k.create(1)
	if event() != code {
		t.Fatal("a second room while the first is open changes nothing")
	}
	k.h.Close(k.gameID(side))
	k.send(code, 1, host, ClientMessage{Type: "start"})
	k.finish(code)
	if other, _ := k.create(5); event() == other {
		t.Fatal("only the event's own host")
	}
	next, nextHost := k.create(1)
	if event() != next {
		t.Fatalf("after the game: %s, want %s", event(), next)
	}
	k.send(next, 1, nextHost, ClientMessage{Type: "leave"})
	third, _ := k.create(1)
	if event() != third {
		t.Fatal("after the host closed the lobby")
	}
	k.h.Close(k.gameID(third))
	if fourth, _ := k.create(1); event() == fourth {
		t.Fatal("not after staff closed it")
	}
}

func TestAnEventReadFromTheSettingsDoesNotUndoAChange(t *testing.T) {
	k := newKit(t)
	k.h.EndEvent()
	k.h.loadedEvent(true)
	if k.h.Event(1).On {
		t.Fatal("staff ended it")
	}
}
