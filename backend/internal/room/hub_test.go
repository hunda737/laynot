package room

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"laynot/backend/internal/question"
)

// --- test kit --------------------------------------------------------------------------------

type fakeConn struct {
	mu     sync.Mutex
	msgs   [][]byte
	closed bool
}

func (c *fakeConn) Send(b []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closed {
		c.msgs = append(c.msgs, b)
	}
}

func (c *fakeConn) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
}

func (c *fakeConn) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

func (c *fakeConn) all() []map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []map[string]any
	for _, b := range c.msgs {
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		out = append(out, m)
	}
	return out
}

// last is the most recent message of a type ("" for any).
func (c *fakeConn) last(typ string) map[string]any {
	all := c.all()
	for i := len(all) - 1; i >= 0; i-- {
		if typ == "" || all[i]["type"] == typ {
			return all[i]
		}
	}
	return nil
}

func (c *fakeConn) state(t *testing.T) Snapshot {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := len(c.msgs) - 1; i >= 0; i-- {
		var s Snapshot
		if json.Unmarshal(c.msgs[i], &s) == nil && s.Type == "state" {
			return s
		}
	}
	t.Fatal("no snapshot received")
	return Snapshot{}
}

// errorCode is the code of the last message if it was an error, or "".
func (c *fakeConn) errorCode() string {
	if m := c.last(""); m != nil && m["type"] == "error" {
		return m["code"].(string)
	}
	return ""
}

func (c *fakeConn) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.msgs = nil
}

// unansweredMs is how long a question stays open when someone never answers it.
const unansweredMs = QuestionMs + LateAnswerMs

type kit struct {
	t       *testing.T
	h       *Hub
	clock   time.Time
	paid    []Payout
	payFail bool
}

func newKit(t *testing.T) *kit {
	k := &kit{t: t, clock: time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)}
	k.h = NewHub(Deps{
		Identity: func(_ context.Context, id int64) (Identity, error) {
			return Identity{UserID: id, Code: "p" + strconv.FormatInt(id, 10), Name: fmt.Sprintf("User %d", id), Named: true}, nil
		},
		Questions: func(_ context.Context, _ question.LiveTopic, n int) ([]Question, error) {
			qs := make([]Question, n)
			for i := range qs {
				qs[i] = Question{ID: fmt.Sprintf("q%d", i+1), Order: []int{0, 1, 2, 3}}
			}
			return qs, nil
		},
		Pay: func(_ context.Context, p Payout) error {
			if k.payFail {
				return errors.New("db down")
			}
			k.paid = append(k.paid, p)
			return nil
		},
	})
	k.h.SetClock(func() time.Time { return k.clock })
	return k
}

func (k *kit) advance(d time.Duration) {
	k.clock = k.clock.Add(d)
	k.h.Tick(context.Background())
}

// flush is the next tick with no time passing: what has waited is sent.
func (k *kit) flush() { k.h.Tick(context.Background()) }

func (k *kit) create(host int64) (code string, conn *fakeConn) {
	k.t.Helper()
	info, err := k.h.Create(context.Background(), host, CreateOptions{})
	if err != nil {
		k.t.Fatal(err)
	}
	return info.Code, k.join(info.Code, host)
}

func (k *kit) identity(id int64) Identity {
	i, _ := k.h.deps.Identity(context.Background(), id)
	return i
}

func (k *kit) tryJoin(code string, id int64) (*fakeConn, bool) {
	c := &fakeConn{}
	return c, k.h.Attach(code, k.identity(id), c, false)
}

func (k *kit) join(code string, id int64) *fakeConn {
	k.t.Helper()
	c, ok := k.tryJoin(code, id)
	if !ok {
		k.t.Fatalf("player %d refused: %v", id, c.last(""))
	}
	return c
}

func (k *kit) send(code string, id int64, c *fakeConn, m ClientMessage) { k.h.Handle(code, id, c, m) }

func (k *kit) answer(code string, id int64, c *fakeConn, index, pick, clientMs int) {
	k.send(code, id, c, ClientMessage{Type: "answer", Index: &index, Pick: &pick, ClientMs: float64(clientMs)})
}

// game is a started room: host 1 and players 2..n, all connected.
type game struct {
	k     *kit
	code  string
	conns map[int64]*fakeConn
}

func (k *kit) startGame(n int) *game {
	k.t.Helper()
	code, host := k.create(1)
	g := &game{k: k, code: code, conns: map[int64]*fakeConn{1: host}}
	for id := int64(2); id <= int64(n); id++ {
		g.conns[id] = k.join(code, id)
	}
	k.send(code, 1, host, ClientMessage{Type: "start"})
	return g
}

func (g *game) snap(id int64) Snapshot { return g.conns[id].state(g.k.t) }

func (g *game) answer(id int64, index, pick, clientMs int) {
	g.k.answer(g.code, id, g.conns[id], index, pick, clientMs)
}

func (k *kit) hostConn(code string) *fakeConn { return k.h.rooms[code].players[1].conn.(*fakeConn) }

// --- creating and joining --------------------------------------------------------------------

func TestCreateIssuesUniqueFourDigitCodesAndGameIDs(t *testing.T) {
	k := newKit(t)
	codes, games := map[string]bool{}, map[string]bool{}
	for host := int64(1); host <= 60; host++ {
		info, err := k.h.Create(context.Background(), host, CreateOptions{})
		if err != nil {
			t.Fatal(err)
		}
		n, _ := strconv.Atoi(info.Code)
		if len(info.Code) != 4 || n < 1000 || n > 9999 || codes[info.Code] {
			t.Fatalf("bad or duplicate code %q", info.Code)
		}
		codes[info.Code] = true
		if info.Players != 1 || info.MaxPlayers != MaxPlayers || info.Phase != "lobby" || info.HostName != fmt.Sprintf("User %d", host) {
			t.Fatalf("info: %+v", info)
		}
	}
	for _, r := range k.h.List() {
		if games[r.ID] {
			t.Fatalf("duplicate game id %s", r.ID)
		}
		games[r.ID] = true
	}
}

func TestACodeIsReusedAfterClosingButIsANewGame(t *testing.T) {
	k := newKit(t)
	first, _ := k.h.Create(context.Background(), 1, CreateOptions{})
	id1 := k.h.List()[0].ID
	k.h.Close(id1)
	// Fill every other code, so the only free one is the one that closed.
	for c := 1000; c <= 9999; c++ {
		if s := strconv.Itoa(c); s != first.Code {
			k.h.rooms[s] = &room{code: s}
		}
	}
	k.clock = k.clock.Add(time.Second)
	again, err := k.h.Create(context.Background(), 2, CreateOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if again.Code != first.Code {
		t.Fatalf("expected the freed code %s, got %s", first.Code, again.Code)
	}
	if k.h.rooms[again.Code].id == id1 {
		t.Fatal("a reused code must be a new game id")
	}
}

func TestHostingLimit(t *testing.T) {
	k := newKit(t)
	for range MaxHosting {
		if _, err := k.h.Create(context.Background(), 1, CreateOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := k.h.Create(context.Background(), 1, CreateOptions{}); !errors.Is(err, ErrRoomLimit) {
		t.Fatalf("err %v", err)
	}
}

func TestLookupRefusals(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	if _, r := k.h.Lookup("0001", 2); r != ErrNotFound {
		t.Fatalf("unknown: %q", r)
	}
	if info, r := k.h.Lookup(code, 2); r != "" || info.Players != 1 || info.Phase != "lobby" {
		t.Fatalf("open lobby: %+v %q", info, r)
	}
	for id := int64(2); id <= MaxPlayers; id++ {
		k.join(code, id)
	}
	if _, r := k.h.Lookup(code, MaxPlayers+1); r != ErrFull {
		t.Fatalf("full: %q", r)
	}
	if _, r := k.h.Lookup(code, 7); r != "" { // already in: a dropped player can reopen it
		t.Fatalf("a member of a full room: %q", r)
	}
	k.send(code, 1, host, ClientMessage{Type: "start"})
	if _, r := k.h.Lookup(code, MaxPlayers+1); r != ErrStarted {
		t.Fatalf("started: %q", r)
	}
	if _, r := k.h.Lookup(code, 7); r != "" {
		t.Fatalf("a member of a started room: %q", r)
	}
	k.h.Close(k.h.List()[0].ID)
	if _, r := k.h.Lookup(code, 2); r != "closed" {
		t.Fatalf("closed: %q", r)
	}
	k.advance(ClosedMemory + time.Second)
	if _, r := k.h.Lookup(code, 2); r != ErrNotFound {
		t.Fatalf("forgotten: %q", r)
	}
}

func TestJoinRefusalsSendTheRightError(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	if c, ok := k.tryJoin("4242", 2); ok || c.errorCode() != ErrNotFound {
		t.Fatalf("unknown room: %v", c.last(""))
	}
	for id := int64(2); id <= MaxPlayers; id++ {
		k.join(code, id)
	}
	if c, ok := k.tryJoin(code, MaxPlayers+1); ok || c.errorCode() != ErrFull {
		t.Fatalf("one player too many: %v", c.last(""))
	}
	k.send(code, 1, host, ClientMessage{Type: "start"})
	if c, ok := k.tryJoin(code, MaxPlayers+1); ok || c.errorCode() != ErrStarted {
		t.Fatalf("after the start: %v", c.last(""))
	}
	k.h.Close(k.h.List()[0].ID)
	if c, ok := k.tryJoin(code, 5); ok || c.last("closed")["reason"] != "admin" {
		t.Fatalf("a closed room says why: %v", c.last(""))
	}
}

func TestLobbySnapshot(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	guest := k.join(code, 2)
	s := guest.state(t)
	if s.Phase != "lobby" || s.Index != -1 || s.Total != 7 || s.Question != nil || s.EndsAtServer != nil || s.You != "p2" || s.HostID != "p1" ||
		len(s.Players) != 2 || !s.Players[0].Host || s.Players[1].Host || !s.Players[1].Connected || s.GameID == "" || s.Code != code ||
		s.Standings != nil || s.Picks != nil || s.Coins != nil || len(s.Yours) != 0 || s.MaxPlayers != MaxPlayers {
		t.Fatalf("lobby snapshot: %+v", s)
	}
	k.flush()
	if host.state(t).Players[1].Name != "User 2" {
		t.Fatal("the host is told when someone joins")
	}
}

// --- starting --------------------------------------------------------------------------------

func TestStartRules(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	k.send(code, 1, host, ClientMessage{Type: "start"})
	if host.errorCode() != ErrNeedPlayers {
		t.Fatalf("alone: %q", host.errorCode())
	}
	guest := k.join(code, 2)
	k.send(code, 2, guest, ClientMessage{Type: "start"})
	if guest.errorCode() != ErrNotHost {
		t.Fatalf("a guest starting: %q", guest.errorCode())
	}
	k.send(code, 1, host, ClientMessage{Type: "start"})
	s := host.state(t)
	if s.Phase != "question" || s.Index != 0 || s.Question == nil || s.Question.ID != "q1" || s.EndsAtServer == nil ||
		*s.EndsAtServer-s.StartedAtServer != 15000 || s.ServerNow != s.StartedAtServer {
		t.Fatalf("started: %+v", s)
	}
	if g := guest.state(t); g.Phase != "question" || g.You != "p2" {
		t.Fatalf("guest: %+v", g)
	}
	k.clock = k.clock.Add(time.Second)
	k.send(code, 1, host, ClientMessage{Type: "start"}) // a second start changes nothing
	if again := host.state(t); again.Index != 0 || again.StartedAtServer != s.StartedAtServer {
		t.Fatal("a second start must not restart the game")
	}
}

func TestUnknownMessageIsAnError(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	k.send(code, 1, host, ClientMessage{Type: "dance"})
	if host.errorCode() != ErrBadMessage {
		t.Fatalf("%q", host.errorCode())
	}
}

// --- the clock -------------------------------------------------------------------------------

func TestPhaseClockRunsTheWholeGame(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	start := k.clock
	type step struct {
		at    time.Duration
		phase string
		index int
	}
	var steps []step
	round := time.Duration(unansweredMs+RevealMs) * time.Millisecond
	for q := 0; q < DefaultQuestions; q++ {
		base := time.Duration(q) * round
		steps = append(steps,
			step{base, "question", q},
			step{base + QuestionMs*time.Millisecond - time.Millisecond, "question", q},
			step{base + unansweredMs*time.Millisecond - time.Millisecond, "question", q}, // waiting for late answers
			step{base + unansweredMs*time.Millisecond, "reveal", q},
		)
	}
	steps = append(steps, step{DefaultQuestions * round, "final", DefaultQuestions - 1})
	for _, s := range steps {
		k.clock = start.Add(s.at)
		k.h.Tick(context.Background())
		got := g.snap(1)
		if got.Phase != s.phase || got.Index != s.index {
			t.Fatalf("at +%v: %s %d, want %s %d", s.at, got.Phase, got.Index, s.phase, s.index)
		}
		if s.phase == "final" {
			if got.EndsAtServer != nil || got.Question != nil || got.StartedAtServer != start.Add(s.at).UnixMilli() {
				t.Fatalf("final: %+v", got)
			}
		} else if length := map[string]int64{"question": QuestionMs, "reveal": RevealMs}[s.phase]; got.Question == nil || got.EndsAtServer == nil || *got.EndsAtServer-got.StartedAtServer != length {
			t.Fatalf("a running phase has a question and its own length, whatever the wait: %+v", got)
		}
	}
}

// A room plays as many questions as it was opened with.
func TestARoomHasItsOwnNumberOfQuestions(t *testing.T) {
	for _, n := range []int{MinQuestions, MaxQuestions} {
		k := newKit(t)
		info, err := k.h.Create(context.Background(), 1, CreateOptions{Questions: n})
		if err != nil {
			t.Fatal(err)
		}
		g := &game{k: k, code: info.Code, conns: map[int64]*fakeConn{1: k.join(info.Code, 1), 2: k.join(info.Code, 2)}}
		k.send(info.Code, 1, g.conns[1], ClientMessage{Type: "start"})
		for q := range n {
			if s := g.snap(1); s.Total != n || s.Phase != "question" || s.Index != q {
				t.Fatalf("%d questions, at %d: %+v", n, q, s)
			}
			k.advance((unansweredMs + RevealMs) * time.Millisecond)
		}
		if s := g.snap(1); s.Phase != "final" || s.Index != n-1 {
			t.Fatalf("%d questions: %+v", n, s)
		}
	}
}

func TestALateTickDoesNotStretchTheGame(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	begin := k.clock
	// The server stalls for 39 s, then ticks. Question 0 closes at 17 and its reveal ends at 20, question 1
	// closes at 37, so 39 s is in question 1's reveal, which began at 37 and not at 39.
	k.advance(39 * time.Second)
	s := g.snap(1)
	if s.Phase != "reveal" || s.Index != 1 {
		t.Fatalf("%s %d", s.Phase, s.Index)
	}
	if want := begin.Add(37 * time.Second).UnixMilli(); s.StartedAtServer != want {
		t.Fatalf("a phase starts when the last one was due to end: %d vs %d", s.StartedAtServer, want)
	}
}

func TestQuestionEndsAtOnceWhenEveryoneHasAnswered(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	k.clock = k.clock.Add(2 * time.Second)
	g.answer(1, 0, 0, 2000)
	g.answer(2, 0, 1, 2000)
	if g.snap(1).Phase != "question" {
		t.Fatal("one player is still thinking")
	}
	k.clock = k.clock.Add(time.Second)
	g.answer(3, 0, 0, 3000)
	s := g.snap(1)
	if s.Phase != "reveal" || s.StartedAtServer != k.clock.UnixMilli() || *s.EndsAtServer-s.StartedAtServer != RevealMs {
		t.Fatalf("early end: %+v", s)
	}
	k.advance(RevealMs * time.Millisecond)
	if s := g.snap(1); s.Phase != "question" || s.Index != 1 || s.StartedAtServer != k.clock.UnixMilli() {
		t.Fatalf("next question: %+v", s)
	}
}

func TestADroppedPlayerHoldsTheQuestionOpenUntilTheyAnswerOrTimeRunsOut(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	k.h.Detach(g.code, 3, g.conns[3]) // player 3's phone drops
	k.flush()
	if s := g.snap(1); s.Players[2].Connected {
		t.Fatal("a dropped player is shown as away")
	}
	g.answer(1, 0, 0, 1000)
	g.answer(2, 0, 0, 1000)
	if g.snap(1).Phase != "question" {
		t.Fatal("a dropped player counts as not answered, so the question runs on")
	}
	k.advance(unansweredMs * time.Millisecond)
	if g.snap(1).Phase != "reveal" {
		t.Fatal("and ends when time runs out")
	}
	back := k.join(g.code, 3)
	if s := back.state(t); s.Phase != "reveal" || s.You != "p3" || !s.Players[2].Connected || s.Yours[0] != nil {
		t.Fatalf("resumed: %+v", s)
	}
}

// --- answering -------------------------------------------------------------------------------

func TestAnswerRefusals(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	c := g.conns[1]
	idx := func(n int) *int { return &n }
	for name, m := range map[string]ClientMessage{
		"no index":      {Type: "answer", Pick: idx(0)},
		"no pick":       {Type: "answer", Index: idx(0)},
		"negative":      {Type: "answer", Index: idx(-1), Pick: idx(0)},
		"past the end":  {Type: "answer", Index: idx(7), Pick: idx(0)},
		"pick too high": {Type: "answer", Index: idx(0), Pick: idx(4)},
		"pick negative": {Type: "answer", Index: idx(0), Pick: idx(-1)},
	} {
		c.clear()
		k.send(g.code, 1, c, m)
		if c.errorCode() != ErrBadAnswer {
			t.Errorf("%s: %q", name, c.errorCode())
		}
	}
	c.clear()
	g.answer(1, 1, 0, 100) // a question that isn't the current one
	if c.errorCode() != ErrTooLate {
		t.Fatalf("wrong question: %q", c.errorCode())
	}
	g.answer(1, 0, 2, 3000)
	g.answer(1, 0, 0, 100)
	if c.errorCode() != ErrAlreadyAnswered {
		t.Fatalf("second answer: %q", c.errorCode())
	}
	if p := g.snap(1).Yours[0]; p == nil || *p.Pick != 2 {
		t.Fatalf("the first answer stands: %+v", p)
	}
	k.advance(unansweredMs * time.Millisecond)
	g.conns[1].clear()
	g.conns[2].clear()
	g.answer(2, 0, 0, 100)
	if g.conns[2].errorCode() != ErrTooLate {
		t.Fatalf("after time: %q", g.conns[2].errorCode())
	}
	if g.conns[1].last("error") != nil {
		t.Fatal("a refusal goes only to the sender")
	}
}

func TestScoringUsesTheServersClockNotThePhones(t *testing.T) {
	k := newKit(t)
	g := k.startGame(4)
	k.clock = k.clock.Add(5 * time.Second)
	g.answer(1, 0, 0, 5000) // honest: 5000 ms
	g.answer(2, 0, 0, 0)    // claims to be instant: no earlier than 3 s before the server saw it, so 2000 ms
	g.answer(3, 0, 0, 9000) // claims to be slower than the server saw: 5000 ms
	g.answer(4, 0, 3, 100)  // wrong
	pts := func(id int64) int { return *g.snap(id).Yours[0].Points }
	// 100 + round(50 * (15000 - ms) / 15000): 5000 ms is 133, 2000 ms is 143.
	if pts(1) != 133 || pts(2) != 143 || pts(3) != 133 || pts(4) != 0 {
		t.Fatalf("points: %d %d %d %d", pts(1), pts(2), pts(3), pts(4))
	}
}

// --- waiting for late answers ----------------------------------------------------------------

func TestAnAnswerTappedInTimeCountsWhenItArrivesLate(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	g.answer(1, 0, 0, 0)
	k.advance((QuestionMs + 1500) * time.Millisecond)
	s := g.snap(1)
	if s.Phase != "question" || *s.EndsAtServer-s.StartedAtServer != QuestionMs {
		t.Fatalf("the question waits, and still ends at 15 s on the phones: %+v", s)
	}
	g.answer(2, 0, 0, 14000)
	mine := g.snap(2)
	if mine.Phase != "question" || mine.Yours[0] == nil || *mine.Yours[0].Pick != 0 || mine.Yours[0].Points != nil {
		t.Fatalf("taken, with its points hidden while player 3 can still answer: %+v", mine)
	}
	g.answer(3, 0, 1, 14900) // the last one: nothing left to wait for
	s = g.snap(2)
	if s.Phase != "reveal" || s.StartedAtServer != k.clock.UnixMilli() || *s.EndsAtServer-s.StartedAtServer != RevealMs {
		t.Fatalf("the last answer ends the wait: %+v", s)
	}
	if *s.Yours[0].Points != 103 { // 100 + round(50 * 1000 / 15000)
		t.Fatalf("scored from the tap: %d", *s.Yours[0].Points)
	}
}

func TestAnAnswerTappedAfterTimeIsRefusedDuringTheWait(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	k.advance((QuestionMs + 1000) * time.Millisecond)
	for _, clientMs := range []int{QuestionMs + 1, QuestionMs + 900, -1} { // -1 is no time at all: the server's is used
		g.answer(1, 0, 0, clientMs)
		if g.conns[1].errorCode() != ErrTooLate {
			t.Fatalf("%d: %q", clientMs, g.conns[1].errorCode())
		}
	}
	g.answer(1, 0, 0, QuestionMs)
	if g.snap(1).Yours[0] == nil {
		t.Fatal("a tap on the last moment counts")
	}
	k.advance(time.Second)
	if g.snap(2).Phase != "reveal" {
		t.Fatal("the wait is 2 s at most")
	}
	g.answer(2, 0, 0, 14000)
	if g.conns[2].errorCode() != ErrTooLate {
		t.Fatal("once revealed, no answer is taken")
	}
}

func TestNothingIsRevealedWhileLateAnswersAreAccepted(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	g.answer(1, 0, 0, 0)
	g.conns[2].clear()
	k.advance((QuestionMs + LateAnswerMs - 1) * time.Millisecond)
	for _, s := range []Snapshot{k.join(g.code, 2).state(t), g.snap(1)} {
		if s.Phase != "question" || s.Picks != nil || s.Standings != nil {
			t.Fatalf("%+v", s)
		}
	}
	if y := g.snap(1).Yours[0]; y == nil || y.Points != nil {
		t.Fatalf("not even to the player who answered: %+v", y)
	}
}

func TestTheWaitEndsWhenTheMissingPlayerLeaves(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	g.answer(1, 0, 0, 0)
	g.answer(2, 0, 0, 0)
	k.advance((QuestionMs + 500) * time.Millisecond)
	k.send(g.code, 3, g.conns[3], ClientMessage{Type: "leave"})
	if s := g.snap(1); s.Phase != "reveal" || s.StartedAtServer != k.clock.UnixMilli() {
		t.Fatalf("%+v", s)
	}
}

func TestAPlayerWhoReconnectsDuringTheWaitCanStillSendTheirAnswer(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	g.answer(1, 0, 0, 0)
	k.h.Detach(g.code, 2, g.conns[2])
	k.advance((QuestionMs + 1000) * time.Millisecond)
	g.conns[2] = k.join(g.code, 2)
	g.answer(2, 0, 0, 6000)
	// Tapped at 6 s, but only 3 s of delay is believed, so it is scored as 12 s.
	if s := g.snap(2); s.Phase != "reveal" || *s.Yours[0].Points != 110 {
		t.Fatalf("%+v", s.Yours[0])
	}
}

func TestNobodyAnsweringIsATimeoutWorthNothing(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	k.advance(unansweredMs * time.Millisecond)
	s := g.snap(1)
	if s.Phase != "reveal" || s.Yours[0] != nil || s.Players[0].Answered {
		t.Fatalf("%+v", s)
	}
	playOut(k, g, func(int, int64) (int, bool) { return 0, false })
	st := g.snap(1).Standings
	if len(st) != 2 || st[0].Score != 0 || st[0].Rank != 1 || st[1].Rank != 1 {
		t.Fatalf("a question nobody answered scores nothing: %+v", st)
	}
}

func TestOthersPicksAreHiddenUntilTheReveal(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	k.clock = k.clock.Add(2 * time.Second)
	g.answer(1, 0, 0, 2000)
	g.answer(2, 0, 1, 2000)
	k.flush()

	q := g.snap(3) // player 3 hasn't answered and watches
	if !q.Players[0].Answered || !q.Players[1].Answered || q.Players[2].Answered {
		t.Fatalf("who has answered: %+v", q.Players)
	}
	if q.Picks != nil || q.Standings != nil || q.Coins != nil || len(q.Yours) != 1 || q.Yours[0] != nil {
		t.Fatalf("nothing but 'answered' leaks during a question: %+v", q)
	}
	mine := g.snap(1) // a player's own pick is theirs to see, but not the points yet
	if mine.Yours[0] == nil || *mine.Yours[0].Pick != 0 || mine.Yours[0].Points != nil {
		t.Fatalf("own answer during the question: %+v", mine.Yours[0])
	}

	k.advance(15 * time.Second) // question over, and the wait for player 3
	r := g.snap(1)
	if r.Phase != "reveal" || r.Yours[0].Points == nil || !slices.Equal(r.Picks, []int{33, 33, 0, 0}) {
		t.Fatalf("reveal: %+v picks %v", r.Yours[0], r.Picks)
	}
	if r.Standings != nil {
		t.Fatal("standings are not part of the reveal")
	}
}

// --- standings and coins ---------------------------------------------------------------------

func TestTheRankingComesOnceAtTheEnd(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	// Players 1 and 2 get question 0 right after a second (147 each); player 3 gets only question 1, faster (150).
	k.clock = k.clock.Add(time.Second)
	g.answer(1, 0, 0, 1000)
	g.answer(2, 0, 0, 1000)
	g.answer(3, 0, 2, 1000)
	if s := g.snap(1); s.Phase != "reveal" || s.Standings != nil {
		t.Fatalf("after question 0: %s %+v", s.Phase, s.Standings)
	}
	k.advance(RevealMs * time.Millisecond) // straight on to question 1
	if s := g.snap(1); s.Phase != "question" || s.Index != 1 || s.Standings != nil {
		t.Fatalf("after the reveal: %s %d %+v", s.Phase, s.Index, s.Standings)
	}
	g.answer(1, 1, 1, 1000)
	g.answer(2, 1, 1, 1000)
	g.answer(3, 1, 0, 100)
	k.advance((DefaultQuestions * (unansweredMs + RevealMs)) * time.Millisecond) // nobody answers the rest
	s := g.snap(1)
	if s.Phase != "final" || len(s.Standings) != 3 {
		t.Fatalf("%s %+v", s.Phase, s.Standings)
	}
	for i, want := range []struct {
		name string
		rank int
	}{{"User 3", 1}, {"User 1", 2}, {"User 2", 2}} { // a tie shares its rank
		if r := s.Standings[i]; r.Name != want.name || r.Rank != want.rank || r.Correct != 1 {
			t.Fatalf("row %d: %+v, want %+v", i, r, want)
		}
	}
}

func playOut(k *kit, g *game, answerOf func(q int, id int64) (pick int, ok bool)) {
	for q := 0; q < DefaultQuestions; q++ {
		for id := range g.conns {
			if pick, ok := answerOf(q, id); ok {
				g.answer(id, q, pick, 1000)
			}
		}
		if g.snap(1).Phase == "question" { // someone didn't answer: let the time run out
			k.advance(unansweredMs * time.Millisecond)
		}
		k.advance(RevealMs * time.Millisecond)
	}
}

func TestFinalPaysFiveACorrectAnswerPlusTwentyFiveForFirst(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	// Player 1 gets all 7 right, player 2 gets 3 right, player 3 answers nothing.
	playOut(k, g, func(q int, id int64) (int, bool) {
		switch id {
		case 1:
			return 0, true
		case 2:
			if q < 3 {
				return 0, true
			}
			return 1, true
		}
		return 0, false
	})
	for id, want := range map[int64]int{1: 7*5 + 25, 2: 15, 3: 0} {
		s := g.snap(id)
		if s.Phase != "final" || s.Coins == nil || *s.Coins != want || s.Index != 6 || len(s.Yours) != 7 {
			t.Fatalf("player %d final: phase %s coins %v", id, s.Phase, s.Coins)
		}
	}
	if st := g.snap(1).Standings; st[0].Name != "User 1" || st[0].Rank != 1 || st[1].Rank != 2 || st[2].Rank != 3 {
		t.Fatalf("final standings: %+v", st)
	}
	k.advance(0)
	if k.h.Owed() != 0 {
		t.Fatalf("%d payouts still owed", k.h.Owed())
	}
	got := map[int64]int{}
	for _, p := range k.paid {
		got[p.UserID] += p.Coins
		if p.GameID != g.snap(1).GameID {
			t.Fatalf("paid under the wrong game id: %+v", p)
		}
	}
	if len(k.paid) != 2 || got[1] != 60 || got[2] != 15 {
		t.Fatalf("payouts: %+v", k.paid)
	}
	k.advance(10 * time.Second)
	if len(k.paid) != 2 {
		t.Fatalf("paid again: %+v", k.paid)
	}
}

func TestATieForFirstPaysTheBonusToEach(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	playOut(k, g, func(int, int64) (int, bool) { return 0, true }) // identical answers, identical time
	for id := int64(1); id <= 2; id++ {
		if c := g.snap(id).Coins; c == nil || *c != 60 {
			t.Fatalf("player %d: %v", id, c)
		}
	}
}

func TestAFailedPaymentIsTriedAgain(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	k.payFail = true
	playOut(k, g, func(int, int64) (int, bool) { return 0, true })
	if k.h.Owed() != 2 || len(k.paid) != 0 {
		t.Fatalf("owed %d paid %d", k.h.Owed(), len(k.paid))
	}
	k.payFail = false
	k.advance(time.Second)
	if k.h.Owed() != 0 || len(k.paid) != 2 {
		t.Fatalf("owed %d paid %d", k.h.Owed(), len(k.paid))
	}
}

func TestPlayersWhoLeftMidGameAreNotPaid(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	k.send(g.code, 3, g.conns[3], ClientMessage{Type: "leave"})
	if !g.conns[3].isClosed() {
		t.Fatal("leaving hangs up")
	}
	delete(g.conns, 3)
	playOut(k, g, func(int, int64) (int, bool) { return 0, true })
	k.advance(0)
	for _, p := range k.paid {
		if p.UserID == 3 {
			t.Fatalf("a player who left was paid: %+v", p)
		}
	}
	if st := g.snap(1).Standings; len(st) != 2 {
		t.Fatalf("the standings leave them out: %+v", st)
	}
}

// --- leaving, kicking, closing ---------------------------------------------------------------

func TestHostLeavingTheLobbyClosesTheRoomForEveryone(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	a, b := k.join(code, 2), k.join(code, 3)
	k.send(code, 1, host, ClientMessage{Type: "leave"})
	for name, c := range map[string]*fakeConn{"host": host, "a": a, "b": b} {
		if m := c.last("closed"); m == nil || m["reason"] != "host_left" || !c.isClosed() {
			t.Fatalf("%s: %v closed=%v", name, c.last(""), c.isClosed())
		}
	}
	if _, r := k.h.Lookup(code, 2); r != "closed" {
		t.Fatalf("%q", r)
	}
	if len(k.h.List()) != 0 {
		t.Fatal("the room should be gone")
	}
}

func TestAGuestLeavingTheLobbyJustLeaves(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	a := k.join(code, 2)
	k.send(code, 2, a, ClientMessage{Type: "leave"})
	k.flush()
	if s := host.state(t); len(s.Players) != 1 {
		t.Fatalf("%+v", s.Players)
	}
	k.join(code, 2) // and may come back while it is still a lobby
}

func TestKick(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	a, b := k.join(code, 2), k.join(code, 3)

	k.send(code, 2, a, ClientMessage{Type: "kick", PlayerID: "p3"})
	if a.errorCode() != ErrNotHost {
		t.Fatalf("a guest kicking: %q", a.errorCode())
	}
	k.send(code, 1, host, ClientMessage{Type: "kick", PlayerID: "p1"}) // the host can't remove themselves
	k.send(code, 1, host, ClientMessage{Type: "kick", PlayerID: "nobody"})
	k.flush()
	if len(host.state(t).Players) != 3 {
		t.Fatal("nothing should have changed")
	}
	k.send(code, 1, host, ClientMessage{Type: "kick", PlayerID: "p3"})
	if m := b.last("kicked"); m == nil || m["by"] != "host" || !b.isClosed() {
		t.Fatalf("the kicked player is told and hung up on: %v", b.last(""))
	}
	if s := host.state(t); len(s.Players) != 2 {
		t.Fatalf("%+v", s.Players)
	}
	if c, ok := k.tryJoin(code, 3); ok || c.errorCode() != ErrKicked {
		t.Fatalf("rejoining: %v", c.last(""))
	}
	if _, r := k.h.Lookup(code, 3); r != ErrKicked {
		t.Fatalf("lookup: %q", r)
	}
	k.send(code, 1, host, ClientMessage{Type: "start"}) // once started the host can't remove anyone
	k.send(code, 1, host, ClientMessage{Type: "kick", PlayerID: "p2"})
	if len(host.state(t).Players) != 2 {
		t.Fatal("kick is lobby only")
	}
}

func TestLeavingMidGameLetsTheOthersMoveOn(t *testing.T) {
	k := newKit(t)
	g := k.startGame(3)
	g.answer(1, 0, 0, 1000)
	g.answer(2, 0, 0, 1000)
	if g.snap(1).Phase != "question" {
		t.Fatal("player 3 hasn't answered")
	}
	k.send(g.code, 3, g.conns[3], ClientMessage{Type: "leave"})
	if s := g.snap(1); s.Phase != "reveal" || len(s.Players) != 2 {
		t.Fatalf("a player who left counts as answered: %s, %d players", s.Phase, len(s.Players))
	}
}

func TestEveryoneLeavingClosesTheRoom(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	k.send(g.code, 2, g.conns[2], ClientMessage{Type: "leave"})
	k.send(g.code, 1, g.conns[1], ClientMessage{Type: "leave"})
	if len(k.h.List()) != 0 {
		t.Fatal("a room with nobody left should close")
	}
}

func TestLeavingAfterTheFinalIsOnlyADisconnect(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	playOut(k, g, func(int, int64) (int, bool) { return 0, true })
	k.send(g.code, 2, g.conns[2], ClientMessage{Type: "leave"})
	if !g.conns[2].isClosed() {
		t.Fatal("hung up")
	}
	k.flush()
	if s := g.snap(1); len(s.Players) != 2 || s.Players[1].Connected {
		t.Fatalf("they are still in the results, shown as away: %+v", s.Players)
	}
	k.join(g.code, 2) // and can come back to read the result
}

func TestReconnectingReplacesTheOldConnection(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	old := k.join(code, 2)
	fresh := k.join(code, 2)
	if !old.isClosed() {
		t.Fatal("the first connection should be closed")
	}
	k.send(code, 2, old, ClientMessage{Type: "leave"}) // a stale connection can no longer act
	if s := fresh.state(t); len(s.Players) != 2 {
		t.Fatalf("%+v", s.Players)
	}
	k.h.Detach(code, 2, old) // and detaching the stale one doesn't mark them away
	if !fresh.state(t).Players[1].Connected {
		t.Fatal("a stale detach must not drop the live connection")
	}
}

// Without the reason, the replaced phone takes the drop for a lost network and reconnects, which pushes the
// other phone out, and so on until the game ends.
func TestTheReplacedPhoneIsToldWhy(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	old := k.join(code, 2)
	k.join(code, 2)
	if m := old.last("closed"); m == nil || m["reason"] != "replaced" || !old.isClosed() {
		t.Fatalf("%v closed=%v", old.last(""), old.isClosed())
	}
}

// After a lost network the phone can be back before its old connection has died. It is not another phone.
func TestAPhoneReplacingItsOwnConnectionIsNotTold(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	on := func(device string) *fakeConn {
		id := k.identity(2)
		id.Device = device
		c := &fakeConn{}
		if !k.h.Attach(code, id, c, false) {
			t.Fatalf("refused: %v", c.last(""))
		}
		return c
	}
	first := on("a")
	back := on("a")
	if first.last("closed") != nil || !first.isClosed() {
		t.Fatalf("the same phone: %v closed=%v", first.last(""), first.isClosed())
	}
	on("b")
	if m := back.last("closed"); m == nil || m["reason"] != "replaced" {
		t.Fatalf("another phone: %v", back.last(""))
	}
}

func TestResumeMidGameGetsTheCurrentPhase(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	g.answer(2, 0, 0, 1000)
	k.h.Detach(g.code, 2, g.conns[2])
	k.advance(30 * time.Second) // well into question 1
	back := k.join(g.code, 2)
	s := back.state(t)
	if s.Phase == "lobby" || s.Index < 1 || s.Yours[0] == nil || s.Yours[0].Pick == nil || *s.Yours[0].Pick != 0 {
		t.Fatalf("resumed: %+v", s)
	}
}

func TestIdleLobbyAndFinishedRoomsExpire(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	k.advance(LobbyIdle - time.Minute)
	if len(k.h.List()) != 1 {
		t.Fatal("still open")
	}
	k.join(code, 2) // activity resets the idle clock
	k.advance(LobbyIdle - time.Minute)
	if len(k.h.List()) != 1 {
		t.Fatal("activity should have kept it open")
	}
	k.advance(2 * time.Minute)
	if len(k.h.List()) != 0 {
		t.Fatal("an idle lobby closes after 30 minutes")
	}
	if m := host.last("closed"); m == nil || m["reason"] != "expired" {
		t.Fatalf("%v", host.last(""))
	}

	g := k.startGame(2)
	playOut(k, g, func(int, int64) (int, bool) { return 0, true })
	k.advance(FinalLinger - time.Second)
	if len(k.h.List()) != 1 {
		t.Fatal("a finished room stays for two minutes")
	}
	k.advance(2 * time.Second)
	if len(k.h.List()) != 0 {
		t.Fatal("then closes")
	}
}

func TestAdminCloseEndsTheGameAndPaysNothing(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	g.answer(1, 0, 0, 1000)
	id := k.h.List()[0].ID
	if !k.h.Close(id) {
		t.Fatal("close")
	}
	for _, c := range g.conns {
		if m := c.last("closed"); m == nil || m["reason"] != "admin" || !c.isClosed() {
			t.Fatalf("%v", c.last(""))
		}
	}
	k.advance(10 * time.Minute)
	if k.h.Owed() != 0 || len(k.paid) != 0 {
		t.Fatal("a room closed by staff pays nothing")
	}
	if k.h.Close(id) {
		t.Fatal("closing twice")
	}
	if _, ok := k.h.Detail(id); ok {
		t.Fatal("a closed room has no detail")
	}
}

func TestCloseAllHangsUpOnEveryone(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	k.h.CloseAll()
	for _, c := range g.conns {
		if !c.isClosed() {
			t.Fatal("shutdown must hang up: the HTTP server doesn't close hijacked connections")
		}
	}
}

// --- staff -----------------------------------------------------------------------------------

func TestAdminListDetailAndKick(t *testing.T) {
	k := newKit(t)
	code, _ := k.create(1)
	k.clock = k.clock.Add(time.Minute)
	other, _ := k.h.Create(context.Background(), 9, CreateOptions{})
	list := k.h.List()
	if len(list) != 2 || list[0].Code != other.Code || list[1].Code != code {
		t.Fatalf("newest first: %+v", list)
	}
	if list[0].HostID != 9 || list[0].HostName == nil || *list[0].HostName != "User 9" || list[0].Players != 1 || list[0].Phase != "lobby" ||
		list[0].Index != -1 || list[0].Total != 7 || list[0].StartedAt != nil || list[0].MaxPlayers != MaxPlayers {
		t.Fatalf("row: %+v", list[0])
	}

	conns := map[int64]*fakeConn{}
	for id := int64(2); id <= 3; id++ {
		conns[id] = k.join(code, id)
	}
	id := list[1].ID
	d, ok := k.h.Detail(id)
	if !ok || len(d.Players) != 3 || !d.Players[0].Host || d.Players[0].Score != nil || d.Players[0].Correct != nil || d.Room.Players != 3 {
		t.Fatalf("lobby detail: %+v", d)
	}
	k.send(code, 1, k.hostConn(code), ClientMessage{Type: "start"})
	k.clock = k.clock.Add(time.Second)
	for uid, c := range conns {
		k.answer(code, uid, c, 0, 0, 1000)
	}
	k.answer(code, 1, k.hostConn(code), 0, 0, 1000)
	d, _ = k.h.Detail(id)
	if d.Room.Phase != "reveal" || d.Room.StartedAt == nil || *d.Players[0].Score <= 0 || *d.Players[0].Correct != 1 {
		t.Fatalf("detail in game: %+v", d)
	}

	got, found, err := k.h.Kick(id, 2)
	if err != nil || !found || got == nil || len(got.Players) != 2 {
		t.Fatalf("kick: %+v %v %v", got, found, err)
	}
	if m := conns[2].last("kicked"); m == nil || m["by"] != "admin" || !conns[2].isClosed() {
		t.Fatalf("%v", conns[2].last(""))
	}
	if _, r := k.h.Lookup(code, 2); r != ErrKicked {
		t.Fatalf("barred: %q", r)
	}
	if _, found, _ := k.h.Kick(id, 2); found {
		t.Fatal("already gone")
	}
	if _, found, _ := k.h.Kick(id, 77); found {
		t.Fatal("never there")
	}
	if _, found, err := k.h.Kick(id, 1); !found || !errors.Is(err, ErrHostKick) {
		t.Fatalf("the host can't be removed: %v %v", found, err)
	}
	if _, found, _ := k.h.Kick("nope", 2); found {
		t.Fatal("no such room")
	}
}

// A busy room is told of joins and answers together, once a tick, not once each.
func TestChangesAreSentTogetherOnTheTick(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	host.clear()
	k.join(code, 2)
	guest := k.join(code, 3)
	if n := len(host.all()); n != 0 {
		t.Fatalf("the host was sent %d messages before the tick", n)
	}
	if s := guest.state(t); len(s.Players) != 3 {
		t.Fatalf("a player's own join is answered at once: %+v", s.Players)
	}
	k.flush()
	if n := len(host.all()); n != 1 || len(host.state(t).Players) != 3 {
		t.Fatalf("one snapshot with both joins: %d", n)
	}
	k.flush()
	if n := len(host.all()); n != 1 {
		t.Fatalf("nothing new to send: %d", n)
	}
}

func TestCompactPlayersAreToldOnlyWhoAnswered(t *testing.T) {
	k := newKit(t)
	code, host := k.create(1)
	old := k.join(code, 2)
	compact := &fakeConn{}
	k.h.Attach(code, k.identity(3), compact, true)
	k.join(code, 4)
	k.send(code, 1, host, ClientMessage{Type: "start"})
	host.clear()
	old.clear()
	compact.clear()

	k.answer(code, 1, host, 0, 0, 100)
	k.answer(code, 4, k.h.rooms[code].players[4].conn.(*fakeConn), 0, 1, 100)
	if len(compact.all()) != 0 || len(old.all()) != 0 || host.state(t).Yours[0] == nil {
		t.Fatal("only the one answering hears at once")
	}
	k.flush()
	got := compact.all()
	if len(got) != 1 || got[0]["type"] != "answered" || got[0]["index"] != float64(0) || fmt.Sprint(got[0]["ids"]) != "[p1 p4]" {
		t.Fatalf("compact: %v", got)
	}
	if s := old.state(t); !s.Players[0].Answered || !s.Players[3].Answered {
		t.Fatalf("an older app still gets a snapshot: %+v", s.Players)
	}

	// The last answer ends the question, and everyone gets the whole reveal at once.
	compact.clear()
	k.answer(code, 2, old, 0, 0, 100)
	k.answer(code, 3, compact, 0, 0, 100)
	if s := compact.state(t); s.Phase != "reveal" || len(compact.all()) != 1 {
		t.Fatalf("reveal: %d %s", len(compact.all()), s.Phase)
	}
}

// Looking a room up may move its clock on; the players in it must still be told.
func TestALookupThatMovesTheClockTellsThePlayers(t *testing.T) {
	k := newKit(t)
	g := k.startGame(2)
	k.clock = k.clock.Add(unansweredMs * time.Millisecond)
	k.h.Lookup(g.code, 1)
	if s := g.snap(2); s.Phase != "reveal" {
		t.Fatalf("phase %s", s.Phase)
	}
}
