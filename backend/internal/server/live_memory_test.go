package server

import (
	"context"
	"slices"
	"sync"
	"testing"

	"laynot/backend/internal/question"
	"laynot/backend/internal/room"
)

// --- helpers ---------------------------------------------------------------------------------

func (e *env) draw(topic question.LiveTopic, n int) []string {
	e.t.Helper()
	list, err := e.deps.Questions.LiveQuestions(context.Background(), topic, n)
	if err != nil {
		e.t.Fatal(err)
	}
	ids := make([]string, len(list))
	for i, q := range list {
		if slices.Contains(ids[:i], q.ID) {
			e.t.Fatalf("%s twice in one game", q.ID)
		}
		ids[i] = q.ID
	}
	if len(ids) != n {
		e.t.Fatalf("%d questions, want %d", len(ids), n)
	}
	return ids
}

func (e *env) left(id int64) question.PoolCount {
	e.t.Helper()
	p, err := e.deps.Questions.Pool(context.Background(), id)
	if err != nil {
		e.t.Fatal(err)
	}
	n, err := e.deps.Questions.CountPools(context.Background(), []int64{id})
	if err != nil {
		e.t.Fatal(err)
	}
	if n.Total != p.Total || n.Left != p.Left {
		e.t.Fatalf("the two counts differ: %+v and %+v", n, p)
	}
	return n
}

func (e *env) wantLeft(id int64, left, total int) {
	e.t.Helper()
	if n := e.left(id); n.Left != left || n.Total != total {
		e.t.Fatalf("%d of %d left, want %d of %d", n.Left, n.Total, left, total)
	}
}

func (e *env) sql(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), sql, args...); err != nil {
		e.t.Fatal(err)
	}
}

// playedIDs is what the last n draws of the database took, newest first.
func (e *env) playedIDs(draws int) []string {
	return e.column(`SELECT question_id FROM live_question_draws WHERE draw IN (SELECT DISTINCT draw FROM live_question_draws ORDER BY draw DESC LIMIT $1)`, draws)
}

// poolOf makes a pool of these questions.
func (e *env) poolOf(tok, name string, ids ...string) lPool {
	e.t.Helper()
	p := e.newPool(tok, name)
	if out := e.poolAdd(tok, p.ID, ids...); len(out.Done) != len(ids) {
		e.t.Fatalf("%+v", out)
	}
	return p
}

// --- no repeats ------------------------------------------------------------------------------

func TestAPoolIsPlayedWholeBeforeAnythingRepeats(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	cat := e.bigCategory()
	// Lopsided on purpose: the last games have to use the levels that are left.
	ids := append(e.categoryIDs(cat, "easy", 15), append(e.categoryIDs(cat, "medium", 5), e.categoryIDs(cat, "hard", 4)...)...)
	p := e.poolOf(s.editor.AccessToken, "Event", ids...)
	topic := question.LiveTopic{PoolID: p.ID}
	e.wantLeft(p.ID, 24, 24)

	var order []string
	for g := 1; g <= 3; g++ {
		order = append(order, e.draw(topic, 7)...)
		e.wantLeft(p.ID, 24-7*g, 24)
	}
	fourth := e.draw(topic, 7) // the 3 that are left, then 4 of the first game's
	if n := within(fourth, order); n != 4 || within(fourth, order[:7]) != 4 {
		t.Fatalf("%d repeats, %d of them from the first game", n, within(fourth, order[:7]))
	}
	order = append(order, fourth...)
	if within(ids, order) != 24 {
		t.Fatal("the round ended before every question was played")
	}
	e.wantLeft(p.ID, 17, 24)

	// From here on a question is only played again after the 17 others that weren't in its game or the next.
	for range 20 {
		order = append(order, e.draw(topic, 7)...)
	}
	if within(order, ids) != len(order) {
		t.Fatal("a question from outside the pool")
	}
	lastAt := map[string]int{}
	for i, id := range order {
		if at, ok := lastAt[id]; ok {
			since := map[string]bool{}
			for _, other := range order[at/7*7 : (i/7+1)*7] { // both games whole: inside a game the order is by level
				since[other] = true
			}
			if len(since) != 24 {
				t.Fatalf("%s came back after only %d of the pool", id, len(since))
			}
		}
		lastAt[id] = i
	}
}

func TestRoomsStartingTogetherShareNothing(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.poolOf(s.editor.AccessToken, "Event", e.categoryIDs(e.bigCategory(), "", 35)...)
	for _, topic := range []question.LiveTopic{{PoolID: p.ID}, {}} {
		var wg sync.WaitGroup
		var mu sync.Mutex
		var all []string
		for i := range 5 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				host := s.admin.User.ID
				if i%2 == 1 {
					host = s.editor.User.ID
				}
				_, err := e.deps.Rooms.Create(context.Background(), host, room.CreateOptions{Topic: topic})
				list, err2 := []question.PlayQuestion(nil), error(nil)
				if err != nil { // this host has 3 rooms already: draw without one
					list, err2 = e.deps.Questions.LiveQuestions(context.Background(), topic, 7)
				}
				mu.Lock()
				defer mu.Unlock()
				if err2 != nil {
					t.Error(err2)
				}
				for _, q := range list {
					all = append(all, q.ID)
				}
			}()
		}
		wg.Wait()
		all = e.playedIDs(5)
		slices.Sort(all)
		if len(all) != 35 || len(slices.Compact(all)) != 35 {
			t.Fatalf("%+v: %d questions, %d different", topic, len(all), len(slices.Compact(all)))
		}
	}
	e.wantLeft(p.ID, 0, 35)
}

func TestARestartForgetsNothing(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.poolOf(s.editor.AccessToken, "Event", e.categoryIDs(e.bigCategory(), "", 21)...)
	body := map[string]any{"poolId": p.ID}
	var info rInfo
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, body, &info) // never started: still used
	e.wantLeft(p.ID, 14, 21)

	// A new server on the same database. Its hub knows no rooms.
	deps := NewDeps(e.pool, e.cfg, e.codes)
	deps.SetClock(e.now)
	for range 2 {
		if _, err := deps.Rooms.Create(context.Background(), s.admin.User.ID, room.CreateOptions{Topic: question.LiveTopic{PoolID: p.ID}}); err != nil {
			t.Fatal(err)
		}
	}
	all := e.playedIDs(3)
	slices.Sort(all)
	if len(all) != 21 || len(slices.Compact(all)) != 21 {
		t.Fatalf("%d different of %d", len(slices.Compact(all)), len(all))
	}
	e.wantLeft(p.ID, 0, 21)
}

// A host who already has all their rooms is refused before any question is used.
func TestARefusedRoomUsesNothing(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.poolOf(s.editor.AccessToken, "Event", e.categoryIDs(e.bigCategory(), "", 30)...)
	body := map[string]any{"poolId": p.ID}
	for range room.MaxHosting {
		e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, body, nil)
	}
	e.must(409, "POST", "/v1/rooms", s.admin.AccessToken, body, nil)
	e.wantLeft(p.ID, 30-7*room.MaxHosting, 30)
}

func TestMixedPoolsAreBalancedAndShareTheirMemory(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	tok := s.editor.AccessToken
	ids := e.categoryIDs(e.bigCategory(), "", 38)
	// 20 only in A, 8 in both, 10 only in B; C holds two of A's.
	a := e.poolOf(tok, "A", ids[:28]...)
	b := e.poolOf(tok, "B", ids[20:]...)
	c := e.poolOf(tok, "C", ids[0], ids[1])
	both := question.LiveTopic{PoolIDs: []int64{a.ID, b.ID, a.ID}}
	count := func(left int, pools ...int64) {
		t.Helper()
		n, err := e.deps.Questions.CountPools(context.Background(), pools)
		if err != nil || n.Total != 38 || n.Left != left {
			t.Fatalf("%+v %v, want %d of 38", n, err, left)
		}
	}
	count(38, a.ID, b.ID)

	first := e.draw(both, 6)
	if within(first, ids[:28]) < 3 || within(first, ids[20:]) < 3 {
		t.Fatalf("not balanced: %d from A, %d from B", within(first, ids[:28]), within(first, ids[20:]))
	}
	count(32, a.ID, b.ID)
	e.wantLeft(a.ID, 28-within(first, ids[:28]), 28)
	e.wantLeft(b.ID, 18-within(first, ids[20:]), 18)
	e.wantLeft(c.ID, 2-within(first, ids[:2]), 2)

	// Nothing repeats until all 38 were played, also with games on one pool in between.
	all := first
	all = append(all, e.draw(question.LiveTopic{PoolID: b.ID}, 5)...)
	all = append(all, e.draw(question.LiveTopic{PoolID: a.ID}, 5)...)
	for range 3 {
		all = append(all, e.draw(both, 7)...)
	}
	slices.Sort(all)
	if len(slices.Compact(slices.Clone(all))) != 37 {
		t.Fatalf("%d different of 37", len(slices.Compact(all)))
	}
	count(1, a.ID, b.ID)
}

// One pool's new round doesn't let a shared question back into another pool that still has unplayed ones.
func TestANewRoundInOnePoolLeavesTheOtherAlone(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	tok := s.editor.AccessToken
	ids := e.categoryIDs(e.bigCategory(), "", 27)
	small := e.poolOf(tok, "Small", ids[:7]...)
	big := e.poolOf(tok, "Big", ids...) // the small one's too
	for range 3 {
		if got := e.draw(question.LiveTopic{PoolID: small.ID}, 7); within(got, ids[:7]) != 7 {
			t.Fatalf("%v", got)
		}
	}
	e.wantLeft(big.ID, 20, 27)
	for g := 1; g <= 2; g++ {
		if got := e.draw(question.LiveTopic{PoolID: big.ID}, 10); within(got, ids[:7]) != 0 {
			t.Fatalf("game %d repeats %d", g, within(got, ids[:7]))
		}
	}
	e.wantLeft(big.ID, 0, 27)
}

func TestNearDuplicatesAreOneQuestion(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	ids := e.categoryIDs(e.bigCategory(), "", 12)
	e.sql(`UPDATE questions SET group_id = 'twins' WHERE id = ANY($1)`, []string{ids[0], ids[11]})
	p := e.poolOf(s.editor.AccessToken, "Event", ids[:11]...)
	other := e.poolOf(s.editor.AccessToken, "Other", ids[11])
	e.wantLeft(p.ID, 11, 11)
	// The twin is played from the other pool, so this pool's one is used too.
	if got := e.draw(question.LiveTopic{PoolID: other.ID}, 3); within(got, ids[11:]) != 1 {
		t.Fatalf("%v", got)
	}
	e.wantLeft(p.ID, 10, 11)
	if got := e.draw(question.LiveTopic{PoolID: p.ID}, 10); within(got, ids[:1]) != 0 {
		t.Fatal("the near duplicate came back")
	}
	n, err := e.deps.Questions.CountPools(context.Background(), []int64{p.ID, other.ID})
	if err != nil || n.Total != 11 || n.Left != 0 {
		t.Fatalf("%+v %v", n, err)
	}
}

func TestAPoolSmallerThanAGameIsFilledUp(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	ids := e.categoryIDs(e.bigCategory(), "", 4)
	p := e.poolOf(s.editor.AccessToken, "Tiny", ids...)
	var general []string
	for range 3 {
		got := e.draw(question.LiveTopic{PoolID: p.ID}, 7)
		if within(got, ids) != 4 {
			t.Fatalf("%d of the pool", within(got, ids))
		}
		for _, id := range got {
			if !slices.Contains(ids, id) {
				general = append(general, id)
			}
		}
	}
	slices.Sort(general)
	if len(general) != 9 || len(slices.Compact(general)) != 9 {
		t.Fatal("a general question repeated")
	}
}

func TestACategoryIsPlayedWholeToo(t *testing.T) {
	e := newEnv(t)
	e.seed()
	cat := e.bigCategory()
	total := len(e.categoryIDs(cat, "", 1000))
	var all []string
	for range total / 20 {
		all = append(all, e.draw(question.LiveTopic{Category: cat}, 20)...)
	}
	n := len(all)
	slices.Sort(all)
	if got := len(slices.Compact(all)); got != n || n < 40 {
		t.Fatalf("%d different of %d", got, n)
	}
}

func TestResetPool(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	ids := e.categoryIDs(e.bigCategory(), "", 14)
	p := e.poolOf(s.editor.AccessToken, "Event", ids...)
	other := e.poolOf(s.editor.AccessToken, "Other", ids...)
	topic := question.LiveTopic{PoolID: p.ID}
	e.draw(topic, 7)
	e.wantLeft(p.ID, 7, 14)

	path := "/v1/admin/live-pools/" + itoa(p.ID) + "/reset"
	e.must(403, "POST", path, s.player.AccessToken, map[string]any{}, nil)
	e.must(403, "POST", path, s.editor.AccessToken, map[string]any{}, nil)
	e.wantLeft(p.ID, 7, 14)
	e.must(404, "POST", "/v1/admin/live-pools/999/reset", s.admin.AccessToken, map[string]any{}, nil)
	var got struct{ Left, Total int }
	e.must(200, "POST", path, s.admin.AccessToken, map[string]any{}, &got)
	if got.Left != 14 || got.Total != 14 {
		t.Fatalf("%+v", got)
	}
	e.wantLeft(other.ID, 7, 14)

	// A whole round fits again.
	all := append(e.draw(topic, 7), e.draw(topic, 7)...)
	slices.Sort(all)
	if len(slices.Compact(all)) != 14 {
		t.Fatal("a repeat inside the new round")
	}
	e.wantLeft(p.ID, 0, 14)
}

// --- the host's choices ----------------------------------------------------------------------

func TestHostPicksTheNumberOfQuestions(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	e.must(200, "PUT", "/v1/admin/live-rooms/settings", s.admin.AccessToken, map[string]any{"creators": "everyone", "maxPlayers": 20, "questions": 9}, nil)
	var opts struct{ Questions, MinQuestions, MaxQuestions int }
	e.must(200, "GET", "/v1/rooms/options", s.admin.AccessToken, nil, &opts)
	if opts.Questions != 9 || opts.MinQuestions != room.MinQuestions || opts.MaxQuestions != room.MaxQuestions {
		t.Fatalf("%+v", opts)
	}
	for _, n := range []int{room.MinQuestions - 1, room.MaxQuestions + 1, 0, -5} {
		e.wantCode(400, "questions_invalid", "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{"questions": n})
	}
	e.wantCode(403, "forbidden", "POST", "/v1/rooms", s.player.AccessToken, map[string]any{"questions": 5})
	for _, c := range []struct {
		body map[string]any
		want float64
	}{{map[string]any{"questions": 3}, 3}, {map[string]any{"questions": 20}, 20}, {map[string]any{}, 9}} {
		var info rInfo
		e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, c.body, &info)
		m := e.joinRoom(info.Code, s.admin.AccessToken).state("the lobby", phaseIs("lobby", -1))
		if m["total"] != c.want {
			t.Fatalf("%v: total %v", c.body, m["total"])
		}
	}
}

func TestHostCombinesPools(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	ids := e.categoryIDs(e.bigCategory(), "", 24)
	a, b := e.poolOf(s.editor.AccessToken, "Alpha", ids[:12]...), e.poolOf(s.editor.AccessToken, "Beta", ids[10:]...)

	bad := func(body map[string]any) {
		t.Helper()
		e.wantCode(400, "topic_invalid", "POST", "/v1/rooms", s.admin.AccessToken, body)
	}
	bad(map[string]any{"poolIds": []int64{a.ID, 999}})
	bad(map[string]any{"poolIds": []int64{a.ID, 0}})
	bad(map[string]any{"poolIds": []int64{a.ID, b.ID}, "category": "science"})

	var n question.PoolCount
	path := "/v1/rooms/pool-count?pools=" + itoa(a.ID) + "," + itoa(b.ID)
	e.must(403, "GET", path, s.player.AccessToken, nil, nil)
	e.must(400, "GET", "/v1/rooms/pool-count?pools=x", s.admin.AccessToken, nil, nil)
	e.must(200, "GET", path, s.admin.AccessToken, nil, &n)
	if n.Left != 24 || n.Total != 24 {
		t.Fatalf("%+v", n)
	}

	var info rInfo
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{"poolIds": []int64{a.ID, b.ID}, "questions": 3}, &info)
	guest := e.refUser(7901, "Mulu")
	hs := e.joinRoom(info.Code, s.admin.AccessToken)
	topic, _ := hs.state("the lobby", phaseIs("lobby", -1))["topic"].(map[string]any)
	if topic == nil || topic["poolId"] != nil || len(topic["poolIds"].([]any)) != 2 {
		t.Fatalf("host: %v", topic)
	}
	gs := e.joinRoom(info.Code, guest.tok())
	if m := gs.state("the lobby", phaseIs("lobby", -1)); m["topic"] != nil {
		t.Fatalf("guest: %v", m["topic"])
	}
	// Play again sends the topic back as it came, whichever copy of the app it is.
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, topic, nil)
	// An older app names one pool.
	var old rInfo
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{"poolId": a.ID}, &old)

	// Both names are in the history.
	play := func(code string, hs, gs *rSocket) {
		t.Helper()
		hs.state("two players", func(m map[string]any) bool { return len(m["players"].([]any)) == 2 })
		hs.send(map[string]any{"type": "start"})
		hs.state("a question", phaseIs("question", 0))
	}
	play(info.Code, hs, gs)
	ohs, ogs := e.joinRoom(old.Code, s.admin.AccessToken), e.joinRoom(old.Code, guest.tok())
	play(old.Code, ohs, ogs)
	e.deps.Rooms.CloseAll()
	e.deps.Rooms.SaveHistory(context.Background())
	var list struct {
		Games []struct {
			Code      string
			PoolID    *int64
			PoolName  string
			PoolIDs   []int64
			PoolNames []string
		}
	}
	e.must(200, "GET", "/v1/admin/room-history", s.editor.AccessToken, nil, &list)
	if len(list.Games) != 2 {
		t.Fatalf("%+v", list)
	}
	for _, g := range list.Games {
		ids, names, name := []int64{a.ID, b.ID}, []string{"Alpha", "Beta"}, "Alpha + Beta"
		if g.Code == old.Code {
			ids, names, name = ids[:1], names[:1], "Alpha"
		}
		if !slices.Equal(g.PoolIDs, ids) || !slices.Equal(g.PoolNames, names) || g.PoolID == nil || *g.PoolID != a.ID || g.PoolName != name {
			t.Fatalf("%+v", g)
		}
	}
}
