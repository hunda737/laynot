package server

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"
)

// Wire shapes, declared here so the tests read the API rather than the Go types.
type mgWallet struct {
	Lives      int        `json:"lives"`
	MaxLives   int        `json:"maxLives"`
	Coins      int        `json:"coins"`
	XP         int        `json:"xp"`
	NextLifeAt *time.Time `json:"nextLifeAt"`
}

type mgSpend struct {
	Applied bool     `json:"applied"`
	Wallet  mgWallet `json:"wallet"`
}

type mgResult struct {
	Game        string   `json:"game"`
	Day         string   `json:"day"`
	Points      int      `json:"points"`
	Solved      bool     `json:"solved"`
	Coins       int      `json:"coins"`
	Counted     int      `json:"counted"`
	PointsToday int      `json:"pointsToday"`
	Replayed    bool     `json:"replayed"`
	Wallet      mgWallet `json:"wallet"`
}

type mgPractice struct {
	PracticeID int64    `json:"practiceId"`
	Game       string   `json:"game"`
	Status     string   `json:"status"`
	Coins      int      `json:"coins"`
	Capped     bool     `json:"capped"`
	Wallet     mgWallet `json:"wallet"`
}

type mgGame struct {
	ID        string         `json:"id"`
	MaxPoints int            `json:"maxPoints"`
	Costs     map[string]int `json:"costs"`
	Played    bool           `json:"played"`
	Solved    bool           `json:"solved"`
	Points    int            `json:"points"`
	Counted   int            `json:"counted"`
	Coins     int            `json:"coins"`
}

type mgState struct {
	Day           string   `json:"day"`
	PointsCap     int      `json:"pointsCap"`
	PointsToday   int      `json:"pointsToday"`
	PointsLeft    int      `json:"pointsLeft"`
	CoinsPerSolve int      `json:"coinsPerSolve"`
	Games         []mgGame `json:"games"`
	Practice      struct {
		WinsPaidToday int `json:"winsPaidToday"`
		WinsPaidMax   int `json:"winsPaidMax"`
		Reward        int `json:"reward"`
	} `json:"practice"`
	Wallet mgWallet `json:"wallet"`
}

type mgPlayer struct {
	e   *env
	tg  int64
	tok string
	id  int64
	n   int
}

func (e *env) gamer(tg int64) *mgPlayer {
	s := e.telegramLogin(tg, "gamer")
	return &mgPlayer{e: e, tg: tg, tok: s.AccessToken, id: s.User.ID}
}

// rid returns a request id this player hasn't used.
func (p *mgPlayer) rid() string {
	p.n++
	return fmt.Sprintf("g%d-%d", p.tg, p.n)
}

// relogin gets a fresh access token: tokens last 15 minutes, and some tests move the clock by hours.
func (p *mgPlayer) relogin() { p.tok = p.e.telegramLogin(p.tg, "gamer").AccessToken }

func (p *mgPlayer) wallet() mgWallet {
	p.e.t.Helper()
	var w mgWallet
	p.e.must(200, "GET", "/v1/wallet", p.tok, nil, &w)
	return w
}

func (p *mgPlayer) state() mgState {
	p.e.t.Helper()
	var s mgState
	p.e.must(200, "GET", "/v1/games", p.tok, nil, &s)
	return s
}

func (p *mgPlayer) spend(game, kind, rid string, want int) mgSpend {
	p.e.t.Helper()
	var out mgSpend
	p.e.must(want, "POST", "/v1/games/"+game+"/spend", p.tok, map[string]any{"kind": kind, "requestId": rid}, &out)
	return out
}

func (p *mgPlayer) result(game string, points int, solved bool, want int) mgResult {
	p.e.t.Helper()
	var out mgResult
	p.e.must(want, "POST", "/v1/games/"+game+"/result", p.tok, map[string]any{"points": points, "solved": solved, "requestId": p.rid()}, &out)
	return out
}

func (p *mgPlayer) start(game, rid string, want int) mgPractice {
	p.e.t.Helper()
	var out mgPractice
	p.e.must(want, "POST", "/v1/games/"+game+"/practice", p.tok, map[string]any{"requestId": rid}, &out)
	return out
}

func (p *mgPlayer) finish(game string, id int64, won bool, want int) mgPractice {
	p.e.t.Helper()
	var out mgPractice
	p.e.must(want, "POST", fmt.Sprintf("/v1/games/%s/practice/%d/result", game, id), p.tok, map[string]any{"won": won}, &out)
	return out
}

func (e *env) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), sql, args...); err != nil {
		e.t.Fatal(err)
	}
}

// ledger sums a player's wallet_ledger rows of one kind.
func (e *env) ledger(userID int64, kind string) (rows, coins, lives int) {
	e.t.Helper()
	err := e.pool.QueryRow(context.Background(), `SELECT count(*), coalesce(sum(d_coins), 0), coalesce(sum(d_lives), 0)
		FROM wallet_ledger WHERE user_id = $1 AND kind = $2`, userID, kind).Scan(&rows, &coins, &lives)
	if err != nil {
		e.t.Fatal(err)
	}
	return rows, coins, lives
}

func TestGamesAuthAndBadInput(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8001)

	for _, r := range [][2]string{
		{"GET", "/v1/games"}, {"POST", "/v1/games/blitz/spend"}, {"POST", "/v1/games/blitz/result"},
		{"POST", "/v1/games/blitz/practice"}, {"POST", "/v1/games/blitz/practice/1/result"},
	} {
		e.must(401, r[0], r[1], "", map[string]any{}, nil)
	}

	var eb errBody
	// Unknown games: "fidel" is the Amharic Wordle in the app, not a game id of its own.
	for _, game := range []string{"chess", "fidel", "wordle", "Blitz"} {
		eb = errBody{}
		e.must(404, "POST", "/v1/games/"+game+"/spend", p.tok, map[string]any{"kind": "hint", "requestId": "x"}, &eb)
		if eb.Error.Code != "game_unknown" {
			t.Fatalf("%s: %+v", game, eb)
		}
		e.must(404, "POST", "/v1/games/"+game+"/result", p.tok, map[string]any{"points": 0, "solved": false, "requestId": "x"}, nil)
		e.must(404, "POST", "/v1/games/"+game+"/practice", p.tok, map[string]any{"requestId": "x"}, nil)
	}
	// A kind the game can't sell, a missing request id, and fields the API doesn't know.
	eb = errBody{}
	e.must(400, "POST", "/v1/games/blitz/spend", p.tok, map[string]any{"kind": "hint", "requestId": "x"}, &eb)
	if eb.Error.Code != "spend_invalid" {
		t.Fatalf("a blitz hint: %+v", eb)
	}
	e.must(400, "POST", "/v1/games/groups/spend", p.tok, map[string]any{"kind": "time", "requestId": "x"}, nil)
	e.must(400, "POST", "/v1/games/groups/spend", p.tok, map[string]any{"kind": "", "requestId": "x"}, nil)
	eb = errBody{}
	e.must(400, "POST", "/v1/games/groups/spend", p.tok, map[string]any{"kind": "hint"}, &eb)
	if eb.Error.Code != "request_id_invalid" {
		t.Fatalf("no request id: %+v", eb)
	}
	e.must(400, "POST", "/v1/games/groups/spend", p.tok, map[string]any{"kind": "hint", "requestId": string(make([]rune, 65))}, nil)
	e.must(400, "POST", "/v1/games/groups/spend", p.tok, map[string]any{"kind": "hint", "requestId": "x", "cost": 1}, nil)
	e.must(400, "POST", "/v1/games/groups/result", p.tok, map[string]any{"points": 100, "solved": true}, nil) // no request id
	e.must(400, "POST", "/v1/games/groups/result", p.tok, map[string]any{"points": 100, "solved": true, "requestId": "x", "coins": 999}, nil)
	e.must(400, "POST", "/v1/games/groups/practice", p.tok, map[string]any{}, nil)

	if w := p.wallet(); w.Coins != 50 || w.Lives != 5 {
		t.Fatalf("bad input changed the wallet: %+v", w)
	}
}

func TestGamesSpend(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8002)

	// Blitz sells extra time (20) and skips (15); each charge is one ledger row.
	got := p.spend("blitz", "time", "t1", 200)
	if !got.Applied || got.Wallet.Coins != 30 {
		t.Fatalf("time: %+v", got)
	}
	if n, coins, _ := e.ledger(p.id, "game_blitz_time"); n != 1 || coins != -20 {
		t.Fatalf("ledger: %d rows, %d coins", n, coins)
	}
	// A retry with the same request id isn't charged again.
	got = p.spend("blitz", "time", "t1", 200)
	if got.Applied || got.Wallet.Coins != 30 {
		t.Fatalf("a replay: %+v", got)
	}
	if n, _, _ := e.ledger(p.id, "game_blitz_time"); n != 1 {
		t.Fatalf("the replay wrote %d ledger rows", n)
	}
	// A new request id is a new purchase.
	got = p.spend("blitz", "skip", "s1", 200)
	if !got.Applied || got.Wallet.Coins != 15 {
		t.Fatalf("skip: %+v", got)
	}
	// The same id on a different game or kind is a different request.
	if got = p.spend("blitz", "skip", "t1", 200); !got.Applied || got.Wallet.Coins != 0 {
		t.Fatalf("t1 on another kind: %+v", got)
	}

	// Too poor: 402 with what was missing, and nothing changes.
	for _, c := range []struct {
		game, kind string
		cost       int
	}{{"groups", "hint", 40}, {"player", "choices", 25}, {"wordle-en", "hint", 30}, {"wordle-am", "hint", 30}, {"blitz", "time", 20}} {
		var eb errBody
		e.must(402, "POST", "/v1/games/"+c.game+"/spend", p.tok, map[string]any{"kind": c.kind, "requestId": p.rid()}, &eb)
		if eb.Error.Code != "not_enough_coins" || eb.Error.Details["coins"] != float64(0) || eb.Error.Details["cost"] != float64(c.cost) {
			t.Fatalf("%s %s: %+v", c.game, c.kind, eb)
		}
	}
	if w := p.wallet(); w.Coins != 0 {
		t.Fatalf("a refused spend moved coins: %+v", w)
	}
	var rows int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM wallet_ledger WHERE user_id = $1 AND kind LIKE 'game_%'`, p.id).Scan(&rows)
	if rows != 3 {
		t.Fatalf("%d game ledger rows, want 3 (a refused spend writes none)", rows)
	}
	// A retry of an earlier, charged request still answers even though the balance is now zero.
	if got = p.spend("blitz", "time", "t1", 200); got.Applied {
		t.Fatalf("a replay with no coins left: %+v", got)
	}
}

func TestGamesEachSpendCostsWhatTheAppCharges(t *testing.T) {
	e := newEnv(t)
	for i, c := range []struct {
		game, kind, ledgerKind string
		cost                   int
	}{
		{"blitz", "time", "game_blitz_time", 20},
		{"blitz", "skip", "game_blitz_skip", 15},
		{"groups", "hint", "game_groups_hint", 40},
		{"player", "choices", "game_player_choices", 25},
		{"wordle-en", "hint", "game_wordle_en_hint", 30},
		{"wordle-am", "hint", "game_wordle_am_hint", 30},
	} {
		p := e.gamer(int64(8100 + i))
		got := p.spend(c.game, c.kind, "x", 200)
		if got.Wallet.Coins != 50-c.cost {
			t.Errorf("%s %s: %d coins left, want %d", c.game, c.kind, got.Wallet.Coins, 50-c.cost)
		}
		if n, coins, _ := e.ledger(p.id, c.ledgerKind); n != 1 || coins != -c.cost {
			t.Errorf("%s: ledger %d rows %d coins", c.ledgerKind, n, coins)
		}
	}
}

func TestGamesSpendIsNotSwallowedByAnotherEndpointsRequestID(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8003)
	// The ledger's request ids are unique across every endpoint. Pretend a Topic Play hint used "dup".
	e.exec("INSERT INTO wallet_ledger (user_id, kind, d_coins, request_id) VALUES ($1, 'hint_fifty', -30, 'dup')", p.id)
	e.exec("UPDATE wallets SET coins = 50 WHERE user_id = $1", p.id) // the wallet row exists after the login's first read
	_ = p.wallet()
	got := p.spend("blitz", "time", "dup", 200)
	if !got.Applied || got.Wallet.Coins != 30 {
		t.Fatalf("a game spend must be charged even though another endpoint used the id: %+v", got)
	}
}

func TestGamesDailyResult(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8004)

	// An impossible result is refused.
	for _, c := range []struct {
		game   string
		points int
		solved bool
	}{{"groups", 50, true}, {"groups", 40, false}, {"groups", 0, true}, {"blitz", 455, true}, {"blitz", 90, true}, {"blitz", 35, false},
		{"player", 70, true}, {"wordle-en", 140, true}, {"wordle-am", 10, true}, {"groups", -20, false}} {
		var eb errBody
		e.must(400, "POST", "/v1/games/"+c.game+"/result", p.tok, map[string]any{"points": c.points, "solved": c.solved, "requestId": p.rid()}, &eb)
		if eb.Error.Code != "result_invalid" {
			t.Fatalf("%+v: %+v", c, eb)
		}
	}
	if w := p.wallet(); w.Coins != 50 {
		t.Fatalf("a refused result paid: %+v", w)
	}

	// A solve pays 15 coins, once.
	r := p.result("groups", 80, true, 200)
	if r.Replayed || !r.Solved || r.Coins != 15 || r.Points != 80 || r.Counted != 80 || r.PointsToday != 80 || r.Wallet.Coins != 65 || r.Day != "2026-11-26" {
		t.Fatalf("first result: %+v", r)
	}
	if n, coins, _ := e.ledger(p.id, "game_daily"); n != 1 || coins != 15 {
		t.Fatalf("ledger: %d rows, %d coins", n, coins)
	}
	// The same request again, and a different claim for the same game and day, both return the stored result.
	again := mgResult{}
	e.must(200, "POST", "/v1/games/groups/result", p.tok, map[string]any{"points": 80, "solved": true, "requestId": "same"}, &again)
	e.must(200, "POST", "/v1/games/groups/result", p.tok, map[string]any{"points": 80, "solved": true, "requestId": "same"}, &again)
	if !again.Replayed || again.Wallet.Coins != 65 {
		t.Fatalf("replay: %+v", again)
	}
	better := p.result("groups", 100, true, 200)
	if !better.Replayed || better.Points != 80 || better.Coins != 15 || better.Wallet.Coins != 65 {
		t.Fatalf("a second attempt returns the stored result: %+v", better)
	}
	if n, _, _ := e.ledger(p.id, "game_daily"); n != 1 {
		t.Fatalf("%d payouts", n)
	}

	// A failed game pays nothing but still uses up the day, as in the app.
	f := p.result("player", 0, false, 200)
	if f.Replayed || f.Coins != 0 || f.Wallet.Coins != 65 {
		t.Fatalf("a fail: %+v", f)
	}
	late := p.result("player", 60, true, 200)
	if !late.Replayed || late.Solved || late.Coins != 0 || late.Wallet.Coins != 65 {
		t.Fatalf("a solve after the day's result: %+v", late)
	}
	// An unsolved Blitz keeps its points, which count towards the day.
	b := p.result("blitz", 60, false, 200)
	if b.Coins != 0 || b.Points != 60 || b.PointsToday != 140 {
		t.Fatalf("partial blitz: %+v", b)
	}

	// The state shows what happened.
	st := p.state()
	byID := map[string]mgGame{}
	for _, g := range st.Games {
		byID[g.ID] = g
	}
	if len(st.Games) != 5 || !byID["groups"].Played || !byID["groups"].Solved || byID["groups"].Coins != 15 ||
		byID["player"].Played != true || byID["player"].Solved || byID["wordle-en"].Played || byID["blitz"].Points != 60 {
		t.Fatalf("state: %+v", st.Games)
	}
	if st.PointsToday != 140 || st.PointsLeft != 260 || st.PointsCap != 400 || st.CoinsPerSolve != 15 {
		t.Fatalf("state points: %+v", st)
	}
}

func TestGamesPointsCapCountsInArrivalOrder(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8005)

	// Blitz alone can score 450, past the 400-point cap.
	b := p.result("blitz", 450, true, 200)
	if b.Points != 450 || b.Counted != 400 || b.PointsToday != 400 {
		t.Fatalf("blitz: %+v", b)
	}
	g := p.result("groups", 100, true, 200)
	if g.Points != 100 || g.Counted != 0 || g.PointsToday != 400 {
		t.Fatalf("groups past the cap: %+v", g)
	}
	// The cap limits points, not coins: every solve still pays 15.
	p.result("player", 60, true, 200)
	last := p.result("wordle-en", 120, true, 200)
	if last.Wallet.Coins != 50+4*15 {
		t.Fatalf("coins: %+v", last.Wallet)
	}
	// Raw points are stored in full, so the cap can be retuned.
	var raw int
	_ = e.pool.QueryRow(context.Background(), `SELECT sum(points) FROM game_results WHERE user_id = $1`, p.id).Scan(&raw)
	if raw != 450+100+60+120 {
		t.Fatalf("stored %d raw points", raw)
	}
	st := p.state()
	if st.PointsToday != 400 || st.PointsLeft != 0 {
		t.Fatalf("state: %+v", st)
	}
	for _, g := range st.Games {
		want := map[string]int{"blitz": 400}[g.ID]
		if g.Counted != want {
			t.Fatalf("%s counts %d, want %d", g.ID, g.Counted, want)
		}
	}

	// The order they arrive in decides what counts.
	q := e.gamer(8006)
	q.result("groups", 100, true, 200)
	r := q.result("blitz", 450, true, 200)
	if r.Counted != 300 || r.PointsToday != 400 {
		t.Fatalf("blitz after groups: %+v", r)
	}
}

func TestGamesDayBoundary(t *testing.T) {
	e := newEnv(t) // Thursday 2026-11-26, 09:00 in Addis Ababa
	p := e.gamer(8007)

	p.result("groups", 100, true, 200)
	p.result("blitz", 450, true, 200)
	if st := p.state(); st.Day != "2026-11-26" || st.PointsToday != 400 || !st.Games[0].Played {
		t.Fatalf("today: %+v", st)
	}

	// 23:59 is still the same day.
	e.advance(14*time.Hour + 59*time.Minute)
	p.relogin()
	if r := p.result("player", 60, true, 200); r.Day != "2026-11-26" || r.Wallet.Coins != 50+3*15 {
		t.Fatalf("23:59: %+v", r)
	}
	// Two minutes later it is a new day in Addis Ababa: every game can be played again and the cap is fresh.
	e.advance(2 * time.Minute)
	p.relogin()
	st := p.state()
	if st.Day != "2026-11-27" || st.PointsToday != 0 || st.PointsLeft != 400 {
		t.Fatalf("after midnight: %+v", st)
	}
	for _, g := range st.Games {
		if g.Played {
			t.Fatalf("%s should be playable again: %+v", g.ID, st.Games)
		}
	}
	r := p.result("groups", 60, true, 200)
	if r.Replayed || r.Day != "2026-11-27" || r.Coins != 15 || r.Counted != 60 || r.PointsToday != 60 {
		t.Fatalf("a new day's result: %+v", r)
	}
	// Yesterday's rows stay as they were.
	var n, pts int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*), coalesce(sum(points), 0) FROM game_results
		WHERE user_id = $1 AND day = '2026-11-26'`, p.id).Scan(&n, &pts)
	if n != 3 || pts != 100+450+60 {
		t.Fatalf("yesterday: %d rows, %d points", n, pts)
	}
	if rows, coins, _ := e.ledger(p.id, "game_daily"); rows != 4 || coins != 60 {
		t.Fatalf("daily payouts: %d rows, %d coins", rows, coins)
	}
}

func TestGamesConcurrentSpends(t *testing.T) {
	e := newEnv(t)

	t.Run("the same request id charges once", func(t *testing.T) {
		p := e.gamer(8010)
		var wg sync.WaitGroup
		out := make([]mgSpend, 8)
		codes := make([]int, 8)
		for i := range out {
			wg.Add(1)
			go func() {
				defer wg.Done()
				codes[i] = e.call("POST", "/v1/games/blitz/spend", p.tok, map[string]any{"kind": "time", "requestId": "same"}, &out[i])
			}()
		}
		wg.Wait()
		applied := 0
		for i, c := range codes {
			if c != 200 {
				t.Errorf("call %d: status %d", i, c)
			}
			if out[i].Applied {
				applied++
			}
		}
		if t.Failed() {
			return
		}
		if n, coins, _ := e.ledger(p.id, "game_blitz_time"); applied != 1 || n != 1 || coins != -20 || p.wallet().Coins != 30 {
			t.Fatalf("applied %d times, %d ledger rows, %d coins", applied, n, coins)
		}
	})

	t.Run("different requests can't spend more than the player has", func(t *testing.T) {
		p := e.gamer(8011) // 50 coins buys three skips at 15
		var wg sync.WaitGroup
		codes := make([]int, 10)
		for i := range codes {
			wg.Add(1)
			go func() {
				defer wg.Done()
				codes[i] = e.call("POST", "/v1/games/blitz/spend", p.tok, map[string]any{"kind": "skip", "requestId": fmt.Sprintf("s%d", i)}, nil)
			}()
		}
		wg.Wait()
		ok, poor := 0, 0
		for _, c := range codes {
			switch c {
			case 200:
				ok++
			case 402:
				poor++
			default:
				t.Errorf("unexpected status %d (a deadlock would be a 500)", c)
			}
		}
		if t.Failed() {
			return
		}
		if ok != 3 || poor != 7 || p.wallet().Coins != 5 {
			t.Fatalf("%d paid, %d refused, %d coins left", ok, poor, p.wallet().Coins)
		}
		if n, coins, _ := e.ledger(p.id, "game_blitz_skip"); n != 3 || coins != -45 {
			t.Fatalf("ledger: %d rows, %d coins", n, coins)
		}
	})
}

func TestGamesConcurrentResultsPayOnce(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8012)
	var wg sync.WaitGroup
	out := make([]mgResult, 8)
	codes := make([]int, 8)
	for i := range out {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = e.call("POST", "/v1/games/wordle-en/result", p.tok,
				map[string]any{"points": 100, "solved": true, "requestId": fmt.Sprintf("r%d", i)}, &out[i])
		}()
	}
	wg.Wait()
	fresh := 0
	for i, c := range codes {
		if c != 200 {
			t.Errorf("call %d: status %d", i, c)
		}
		if !out[i].Replayed {
			fresh++
		}
	}
	if t.Failed() {
		return
	}
	if n, coins, _ := e.ledger(p.id, "game_daily"); fresh != 1 || n != 1 || coins != 15 || p.wallet().Coins != 65 {
		t.Fatalf("%d fresh results, %d payouts, %d coins", fresh, n, coins)
	}
}

func TestGamesPractice(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8020)

	// Starting stakes a life; the same request id returns the same session and stakes nothing more.
	s := p.start("groups", "start-1", 200)
	if s.Status != "open" || s.PracticeID == 0 || s.Wallet.Lives != 4 || s.Game != "groups" {
		t.Fatalf("start: %+v", s)
	}
	again := p.start("groups", "start-1", 200)
	if again.PracticeID != s.PracticeID || again.Wallet.Lives != 4 || again.Status != "open" {
		t.Fatalf("a retried start: %+v", again)
	}
	if n, _, lives := e.ledger(p.id, "game_practice_stake"); n != 1 || lives != -1 {
		t.Fatalf("stake ledger: %d rows, %d lives", n, lives)
	}
	// The same request id for another game is a separate session.
	other := p.start("player", "start-1", 200)
	if other.PracticeID == s.PracticeID || other.Wallet.Lives != 3 {
		t.Fatalf("another game's start: %+v", other)
	}

	// A win gives the life back and pays 10 coins.
	w := p.finish("groups", s.PracticeID, true, 200)
	if w.Status != "won" || w.Coins != 10 || w.Capped || w.Wallet.Lives != 4 || w.Wallet.Coins != 60 {
		t.Fatalf("win: %+v", w)
	}
	if n, _, lives := e.ledger(p.id, "game_practice_refund"); n != 1 || lives != 1 {
		t.Fatalf("refund ledger: %d rows, %d lives", n, lives)
	}
	if n, coins, _ := e.ledger(p.id, "game_practice_win"); n != 1 || coins != 10 {
		t.Fatalf("win ledger: %d rows, %d coins", n, coins)
	}
	// Reporting again, even a loss, returns the stored outcome and changes nothing.
	for _, won := range []bool{true, false} {
		rep := p.finish("groups", s.PracticeID, won, 200)
		if rep.Status != "won" || rep.Wallet.Lives != 4 || rep.Wallet.Coins != 60 {
			t.Fatalf("repeat result (won=%v): %+v", won, rep)
		}
	}

	// A loss pays nothing and its life stays lost: 5 lives, minus the player game's stake, is 4.
	l := p.finish("player", other.PracticeID, false, 200)
	if l.Status != "lost" || l.Coins != 0 || l.Wallet.Lives != 4 || l.Wallet.Coins != 60 {
		t.Fatalf("loss: %+v", l)
	}
	if rep := p.finish("player", other.PracticeID, true, 200); rep.Status != "lost" || rep.Wallet.Lives != 4 || rep.Wallet.Coins != 60 {
		t.Fatalf("a win reported after a loss: %+v", rep)
	}

	// Sessions belong to their player and their game.
	q := e.gamer(8021)
	e.must(404, "POST", fmt.Sprintf("/v1/games/groups/practice/%d/result", s.PracticeID), q.tok, map[string]any{"won": true}, nil)
	e.must(404, "POST", fmt.Sprintf("/v1/games/blitz/practice/%d/result", s.PracticeID), p.tok, map[string]any{"won": true}, nil)
	e.must(404, "POST", "/v1/games/groups/practice/99999/result", p.tok, map[string]any{"won": true}, nil)
	e.must(404, "POST", "/v1/games/groups/practice/abc/result", p.tok, map[string]any{"won": true}, nil)
	e.must(404, "POST", "/v1/games/groups/practice/0/result", p.tok, map[string]any{"won": true}, nil)
	if w := q.wallet(); w.Coins != 50 || w.Lives != 5 {
		t.Fatalf("someone else's wallet moved: %+v", w)
	}
}

func TestGamesPracticeNeedsALife(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8022)
	_ = p.wallet() // creates the wallet row
	e.exec(`UPDATE wallets SET lives = 0, lives_anchor = $2 WHERE user_id = $1`, p.id, e.now())

	var eb errBody
	e.must(409, "POST", "/v1/games/blitz/practice", p.tok, map[string]any{"requestId": "x"}, &eb)
	if eb.Error.Code != "no_lives" || eb.Error.Details["nextLifeAt"] == nil {
		t.Fatalf("no lives: %+v", eb)
	}
	// The refused start left nothing behind, so the same request id works once a life is back.
	var open int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM game_practice WHERE user_id = $1`, p.id).Scan(&open)
	if open != 0 {
		t.Fatalf("a refused start left %d sessions", open)
	}
	e.advance(31 * time.Minute)
	p.relogin()
	if s := p.start("blitz", "x", 200); s.Status != "open" || s.Wallet.Lives != 0 {
		t.Fatalf("start with the refilled life: %+v", s)
	}
}

func TestGamesPracticePaidWinsAreCappedPerDay(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8023)

	// Each practice win refunds its life, so a player can win again and again. Ten a day are paid.
	for i := 1; i <= 10; i++ {
		s := p.start("wordle-en", fmt.Sprintf("p%d", i), 200)
		if w := p.finish("wordle-en", s.PracticeID, true, 200); w.Coins != 10 || w.Capped {
			t.Fatalf("win %d: %+v", i, w)
		}
	}
	if st := p.state(); st.Practice.WinsPaidToday != 10 || st.Practice.WinsPaidMax != 10 || st.Practice.Reward != 10 || st.Wallet.Coins != 150 {
		t.Fatalf("state: %+v", st)
	}
	// The 11th still gets the life back, but pays nothing.
	s := p.start("wordle-en", "p11", 200)
	if s.Wallet.Lives != 4 {
		t.Fatalf("start: %+v", s)
	}
	w := p.finish("wordle-en", s.PracticeID, true, 200)
	if w.Status != "won" || w.Coins != 0 || !w.Capped || w.Wallet.Lives != 5 || w.Wallet.Coins != 150 {
		t.Fatalf("a win past the cap: %+v", w)
	}
	if rep := p.finish("wordle-en", s.PracticeID, true, 200); !rep.Capped || rep.Coins != 0 {
		t.Fatalf("repeat: %+v", rep)
	}
	if n, coins, _ := e.ledger(p.id, "game_practice_win"); n != 10 || coins != 100 {
		t.Fatalf("win ledger: %d rows, %d coins", n, coins)
	}
	if n, _, lives := e.ledger(p.id, "game_practice_refund"); n != 11 || lives != 11 {
		t.Fatalf("refund ledger: %d rows, %d lives", n, lives)
	}

	// Losses don't use up the cap, and the cap starts over the next day.
	e.advance(24 * time.Hour)
	p.relogin()
	s = p.start("blitz", "p12", 200)
	if w := p.finish("blitz", s.PracticeID, true, 200); w.Coins != 10 || w.Capped {
		t.Fatalf("the next day: %+v", w)
	}
	if st := p.state(); st.Day != "2026-11-27" || st.Practice.WinsPaidToday != 1 {
		t.Fatalf("next day's state: %+v", st)
	}
}

func TestGamesConcurrentPracticeStartsStakeOnce(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8024)
	var wg sync.WaitGroup
	out := make([]mgPractice, 6)
	codes := make([]int, 6)
	for i := range out {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = e.call("POST", "/v1/games/groups/practice", p.tok, map[string]any{"requestId": "same"}, &out[i])
		}()
	}
	wg.Wait()
	for i, c := range codes {
		if c != 200 || out[i].PracticeID != out[0].PracticeID {
			t.Errorf("call %d: status %d, %+v", i, c, out[i])
		}
	}
	if t.Failed() {
		return
	}
	if n, _, lives := e.ledger(p.id, "game_practice_stake"); n != 1 || lives != -1 || p.wallet().Lives != 4 {
		t.Fatalf("%d stakes, %d lives", n, lives)
	}
}

func TestGamesStateForANewPlayer(t *testing.T) {
	e := newEnv(t)
	p := e.gamer(8030)
	st := p.state()
	if st.Day != "2026-11-26" || st.PointsCap != 400 || st.PointsToday != 0 || st.PointsLeft != 400 || st.CoinsPerSolve != 15 ||
		st.Wallet.Coins != 50 || st.Wallet.Lives != 5 || st.Wallet.MaxLives != 5 {
		t.Fatalf("state: %+v", st)
	}
	ids := []string{"blitz", "groups", "player", "wordle-en", "wordle-am"}
	if len(st.Games) != len(ids) {
		t.Fatalf("games: %+v", st.Games)
	}
	for i, g := range st.Games {
		if g.ID != ids[i] || g.Played || g.Solved || g.Points != 0 || g.Counted != 0 || g.Coins != 0 || len(g.Costs) == 0 || g.MaxPoints == 0 {
			t.Fatalf("game %d: %+v", i, g)
		}
	}
	if st.Games[0].Costs["time"] != 20 || st.Games[0].Costs["skip"] != 15 || st.Games[1].Costs["hint"] != 40 || st.Games[2].Costs["choices"] != 25 ||
		st.Games[3].Costs["hint"] != 30 || st.Games[4].Costs["hint"] != 30 || st.Games[0].MaxPoints != 450 {
		t.Fatalf("costs: %+v", st.Games)
	}
	if st.Practice.WinsPaidToday != 0 || st.Practice.WinsPaidMax != 10 || st.Practice.Reward != 10 {
		t.Fatalf("practice: %+v", st.Practice)
	}
}
