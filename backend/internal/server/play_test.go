package server

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"laynot/backend/internal/testutil"
)

// --- helpers -------------------------------------------------------------------------------------

type bankQ struct {
	ID       string `json:"id"`
	Category string `json:"category"`
	Daily    bool   `json:"daily"`
	Picture  string `json:"picture"`
	Choices  []struct {
		En string `json:"en"`
	} `json:"choices"`
}

// bank is the seed file by question id, so tests can tell which choice is right.
func bank(t *testing.T) map[string]bankQ {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(testutil.ModuleRoot(t), "seed", "questions.json"))
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Questions []bankQ `json:"questions"`
	}
	if err := json.Unmarshal(b, &file); err != nil {
		t.Fatal(err)
	}
	out := map[string]bankQ{}
	for _, q := range file.Questions {
		out[q.ID] = q
	}
	return out
}

type walletT struct {
	Lives      int        `json:"lives"`
	MaxLives   int        `json:"maxLives"`
	Coins      int        `json:"coins"`
	XP         int        `json:"xp"`
	AdsLeft    int        `json:"adsLeft"`
	NextLifeAt *time.Time `json:"nextLifeAt"`
}

type roundItemT struct {
	QuestionID string `json:"questionId"`
	Level      string `json:"level"`
	Choices    []struct {
		En string `json:"en"`
	} `json:"choices"`
}

type roundT struct {
	RoundID    int64        `json:"roundId"`
	Category   string       `json:"category"`
	Level      string       `json:"level"`
	Idx        int          `json:"idx"`
	Total      int          `json:"total"`
	Resumed    bool         `json:"resumed"`
	BonusCoins int          `json:"bonusCoins"`
	Items      []roundItemT `json:"items"`
	Wallet     walletT      `json:"wallet"`
}

type ansT struct {
	Idx         int     `json:"idx"`
	Mark        string  `json:"mark"`
	CorrectPick *int    `json:"correctPick"`
	XP          int     `json:"xp"`
	Coins       int     `json:"coins"`
	Wallet      walletT `json:"wallet"`
	Level       string  `json:"level"`
	LevelChange string  `json:"levelChange"`
	Finished    bool    `json:"finished"`
	Status      string  `json:"status"`
	Replayed    bool    `json:"replayed"`
	Summary     *struct {
		Correct, Answered, Total, XP, Coins int
		Status                              string
	} `json:"summary"`
	Nudge *struct {
		Kind       string   `json:"kind"`
		BonusCoins int      `json:"bonusCoins"`
		Suggest    []string `json:"suggest"`
	} `json:"nudge"`
	Next *roundT `json:"next"`
}

type errBody struct {
	Error struct {
		Code    string         `json:"code"`
		Details map[string]any `json:"details"`
	} `json:"error"`
}

// pickFor returns the display position of the right (or a wrong) choice of item.
func pickFor(b map[string]bankQ, it roundItemT, right bool) int {
	correct := b[it.QuestionID].Choices[0].En
	for k, c := range it.Choices {
		if (c.En == correct) == right {
			return k
		}
	}
	panic("no such choice")
}

type player struct {
	e    *env
	b    map[string]bankQ
	tok  string
	reqN int
}

func (e *env) newPlayer(t *testing.T, tgID int64) *player {
	e.seed()
	s := e.telegramLogin(tgID, fmt.Sprintf("p%d", tgID))
	return &player{e: e, b: bank(t), tok: s.AccessToken}
}

// relogin gets a fresh token; the test clock jumps past an access token's lifetime.
func (p *player) relogin(tgID int64) {
	p.tok = p.e.telegramLogin(tgID, fmt.Sprintf("p%d", tgID)).AccessToken
}

func (p *player) req() string { p.reqN++; return fmt.Sprintf("r-%d", p.reqN) }

func (p *player) start(category, mode string) roundT {
	p.e.t.Helper()
	var r roundT
	p.e.must(200, "POST", "/v1/topics/"+category+"/rounds", p.tok, map[string]string{"mode": mode}, &r)
	return r
}

func (p *player) answer(round int64, idx, pick int) ansT {
	p.e.t.Helper()
	var a ansT
	p.e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/answer", round), p.tok,
		map[string]any{"idx": idx, "pick": pick, "requestId": p.req()}, &a)
	return a
}

// playAll answers every remaining question of r, right or wrong, and returns the answers.
func (p *player) playAll(r roundT, right bool) []ansT {
	p.e.t.Helper()
	var out []ansT
	for i, it := range r.Items {
		a := p.answer(r.RoundID, r.Idx+i, pickFor(p.b, it, right))
		out = append(out, a)
		if a.Finished {
			break
		}
	}
	return out
}

func (p *player) wallet() walletT {
	var w walletT
	p.e.must(200, "GET", "/v1/wallet", p.tok, nil, &w)
	return w
}

// --- tests ---------------------------------------------------------------------------------------

func TestTopicRoundFlow(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2001)

	var topics struct {
		Topics []struct {
			ID       string `json:"id"`
			Level    string `json:"level"`
			Playable bool   `json:"playable"`
		} `json:"topics"`
	}
	e.must(200, "GET", "/v1/topics", p.tok, nil, &topics)
	playable := map[string]bool{}
	for _, tp := range topics.Topics {
		playable[tp.ID] = tp.Playable
		if tp.Level != "easy" {
			t.Errorf("%s starts at %s, want easy", tp.ID, tp.Level)
		}
	}
	// Every General question is held back for the Daily Challenge, so it has nothing to play yet.
	if !playable["science"] || playable["general"] {
		t.Fatalf("playable: %v", playable)
	}
	e.must(409, "POST", "/v1/topics/general/rounds", p.tok, nil, nil)
	e.must(404, "POST", "/v1/topics/nonsense/rounds", p.tok, nil, nil)
	e.must(400, "POST", "/v1/topics/science/rounds", p.tok, map[string]string{"mode": "nightmare"}, nil)

	// A round never carries answers or explanations.
	var raw json.RawMessage
	e.must(200, "POST", "/v1/topics/science/rounds", p.tok, map[string]string{"mode": "auto"}, &raw)
	for _, leak := range []string{"correctPick", `"fact"`} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("round response leaks %q: %s", leak, raw)
		}
	}
	var r roundT
	_ = json.Unmarshal(raw, &r)
	if r.Total != 10 || len(r.Items) != 10 || r.Resumed || r.Idx != 0 || r.Wallet.Lives != 5 || r.Wallet.Coins != 50 {
		t.Fatalf("round: %+v", r)
	}

	// A right answer pays by level and reveals the answer.
	a0 := p.answer(r.RoundID, 0, pickFor(p.b, r.Items[0], true))
	if a0.Mark != "correct" || a0.CorrectPick == nil || *a0.CorrectPick != pickFor(p.b, r.Items[0], true) ||
		a0.Coins == 0 || a0.XP == 0 || a0.Wallet.Coins != 50+a0.Coins || a0.Wallet.Lives != 5 {
		t.Fatalf("answer: %+v", a0)
	}

	// A retry with the same request id is not paid twice; another id for the same question is refused.
	var again ansT
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/answer", r.RoundID), p.tok,
		map[string]any{"idx": 0, "pick": pickFor(p.b, r.Items[0], true), "requestId": "r-1"}, &again)
	if !again.Replayed || again.Wallet.Coins != a0.Wallet.Coins || again.Mark != "correct" {
		t.Fatalf("replay: %+v", again)
	}
	e.must(409, "POST", fmt.Sprintf("/v1/rounds/%d/answer", r.RoundID), p.tok,
		map[string]any{"idx": 0, "pick": 0, "requestId": "other"}, nil)
	// Questions can only be answered in order.
	e.must(409, "POST", fmt.Sprintf("/v1/rounds/%d/answer", r.RoundID), p.tok,
		map[string]any{"idx": 5, "pick": 0, "requestId": "ahead"}, nil)

	// Asking for the round again resumes it where the player left off.
	r2 := p.start("science", "auto")
	if r2.RoundID != r.RoundID || !r2.Resumed || r2.Idx != 1 || len(r2.Items) != 9 || r2.Items[0].QuestionID != r.Items[1].QuestionID {
		t.Fatalf("resume: %+v", r2)
	}

	// A wrong answer costs a life and pays nothing.
	a1 := p.answer(r.RoundID, 1, pickFor(p.b, r.Items[1], false))
	if a1.Mark != "wrong" || a1.Coins != 0 || a1.Wallet.Lives != 4 || a1.CorrectPick == nil ||
		*a1.CorrectPick != pickFor(p.b, r.Items[1], true) {
		t.Fatalf("wrong answer: %+v", a1)
	}
	if a1.Wallet.NextLifeAt == nil {
		t.Fatal("a missing life should say when the next one arrives")
	}

	// Finishing the round returns the summary and the next round, without any question repeated.
	var last ansT
	for i := 2; i < 10; i++ {
		last = p.answer(r.RoundID, i, pickFor(p.b, r.Items[i], true))
	}
	if !last.Finished || last.Summary == nil || last.Summary.Total != 10 || last.Summary.Correct != 9 || last.Next == nil {
		t.Fatalf("finish: %+v", last)
	}
	answered := map[string]bool{}
	for _, it := range r.Items {
		answered[it.QuestionID] = true
	}
	for _, it := range last.Next.Items {
		if answered[it.QuestionID] {
			t.Fatalf("next round repeats %s", it.QuestionID)
		}
	}
	e.must(409, "POST", fmt.Sprintf("/v1/rounds/%d/answer", r.RoundID), p.tok,
		map[string]any{"idx": 9, "pick": 0, "requestId": "late"}, nil)
}

func TestTopicLivesAndRefill(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2002)

	r := p.start("football", "easy")
	answers := p.playAll(r, false)
	if len(answers) != 5 {
		t.Fatalf("a round of wrong answers should end after the fifth life, got %d answers", len(answers))
	}
	last := answers[4]
	if !last.Finished || last.Status != "out_of_lives" || last.Wallet.Lives != 0 || last.Next != nil {
		t.Fatalf("out of lives: %+v", last)
	}

	var eb errBody
	e.must(409, "POST", "/v1/topics/football/rounds", p.tok, nil, &eb)
	if eb.Error.Code != "no_lives" || eb.Error.Details["nextLifeAt"] == nil {
		t.Fatalf("want no_lives with nextLifeAt, got %+v", eb)
	}

	// One life comes back every 30 minutes, with the app closed.
	e.advance(29 * time.Minute)
	p.relogin(2002)
	e.must(409, "POST", "/v1/topics/football/rounds", p.tok, nil, nil)
	e.advance(2 * time.Minute)
	p.relogin(2002)
	r = p.start("football", "easy")
	if r.Wallet.Lives != 1 {
		t.Fatalf("lives after 31 minutes: %d", r.Wallet.Lives)
	}

	// A rewarded ad gives a life; a retried request doesn't give two.
	var w walletT
	e.must(200, "POST", "/v1/wallet/ad-reward", p.tok, map[string]string{"requestId": "ad-1"}, &w)
	e.must(200, "POST", "/v1/wallet/ad-reward", p.tok, map[string]string{"requestId": "ad-1"}, &w)
	if w.Lives != 2 || w.AdsLeft != 4 {
		t.Fatalf("after one ad: %+v", w)
	}
	e.must(400, "POST", "/v1/wallet/ad-reward", p.tok, map[string]string{}, nil)

	// The daily sponsored refill fills the hearts, once a day.
	e.must(200, "POST", "/v1/wallet/sponsored-refill", p.tok, nil, &w)
	if w.Lives != 5 {
		t.Fatalf("after the refill: %+v", w)
	}
	e.must(409, "POST", "/v1/wallet/sponsored-refill", p.tok, nil, nil)
	e.must(409, "POST", "/v1/wallet/ad-reward", p.tok, map[string]string{"requestId": "ad-9"}, nil) // already full

	// Wallets start with 5 lives and 50 coins.
	q := e.telegramLogin(2003, "q")
	e.must(200, "GET", "/v1/wallet", q.AccessToken, nil, &w)
	if w.Lives != 5 || w.Coins != 50 {
		t.Fatalf("new wallet: %+v", w)
	}
	e.must(409, "POST", "/v1/wallet/sponsored-refill", q.AccessToken, nil, nil) // nothing to refill
}

func TestTopicNeverRepeatsAndNudges(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2004)

	r := p.start("science", "auto")
	seen := map[string]bool{}
	var nudges []string
	leveledUp := false
	const rounds = 8
	for n := 0; n < rounds; n++ {
		var last ansT
		for i, it := range r.Items {
			if seen[it.QuestionID] {
				t.Fatalf("round %d: %s was served before", n, it.QuestionID)
			}
			seen[it.QuestionID] = true
			if q := p.b[it.QuestionID]; q.Category != "science" || q.Daily {
				t.Fatalf("%s is in category %q, daily=%v", it.QuestionID, q.Category, q.Daily)
			}
			last = p.answer(r.RoundID, r.Idx+i, pickFor(p.b, it, true))
			leveledUp = leveledUp || last.LevelChange == "up"
			if last.Nudge != nil {
				nudges = append(nudges, last.Nudge.Kind)
				if len(last.Nudge.Suggest) == 0 {
					t.Fatalf("a nudge should suggest somewhere to go: %+v", last.Nudge)
				}
			}
		}
		if !last.Finished || last.Next == nil {
			t.Fatalf("round %d: %+v", n, last)
		}
		if n == 1 && !leveledUp {
			t.Fatal("a player who is right every time should move up within two rounds")
		}
		r = *last.Next
	}
	if len(seen) != rounds*10 {
		t.Fatalf("saw %d distinct questions in %d rounds", len(seen), rounds)
	}
	// 20 in a row nudges once (fatigue); 50 in a day nudges once (switch).
	if fmt.Sprint(nudges) != "[fatigue switch]" {
		t.Fatalf("nudges: %v", nudges)
	}

	var topics struct {
		Topics []struct {
			ID, Level string
			Answered  int
			XP        int
			Accuracy  float64
		} `json:"topics"`
	}
	e.must(200, "GET", "/v1/topics", p.tok, nil, &topics)
	for _, tp := range topics.Topics {
		if tp.ID == "science" && (tp.Level == "easy" || tp.Answered != rounds*10 || tp.Accuracy != 1 || tp.XP == 0) {
			t.Fatalf("science standing: %+v", tp)
		}
	}

	// Moving to another category after the nudge pays a bonus, once.
	other := p.start("geography", "auto")
	if other.BonusCoins != 20 {
		t.Fatalf("switch bonus: %d", other.BonusCoins)
	}
	if again := p.start("movies", "auto"); again.BonusCoins != 0 {
		t.Fatalf("bonus paid twice: %d", again.BonusCoins)
	}
}

func TestTopicRecyclesWhenPoolIsExhausted(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2005)
	// Leave "books" with exactly 30 playable questions: the smallest pool a category may have.
	if _, err := e.pool.Exec(t.Context(), `UPDATE questions SET status = 'retired'
		WHERE category_id = 'books' AND NOT daily_eligible AND id NOT IN (
			SELECT id FROM questions WHERE category_id = 'books' AND NOT daily_eligible ORDER BY ord LIMIT 30)`); err != nil {
		t.Fatal(err)
	}

	r := p.start("books", "auto")
	first := map[string]bool{}
	for n := 0; n < 3; n++ {
		var last ansT
		for i, it := range r.Items {
			if first[it.QuestionID] {
				t.Fatalf("round %d repeated %s before the pool was used up", n, it.QuestionID)
			}
			first[it.QuestionID] = true
			e.advance(time.Second) // so "seen longest ago" has an order
			last = p.answer(r.RoundID, r.Idx+i, pickFor(p.b, it, true))
		}
		if last.Next == nil {
			t.Fatalf("round %d: no next round", n)
		}
		r = *last.Next
	}
	if len(first) != 30 {
		t.Fatalf("saw %d distinct questions, want all 30", len(first))
	}

	// Everything has been seen once, so the fourth round recycles: still a full round, no repeats inside it.
	if len(r.Items) != 10 {
		t.Fatalf("recycled round has %d questions", len(r.Items))
	}
	inRound := map[string]bool{}
	for _, it := range r.Items {
		if !first[it.QuestionID] || inRound[it.QuestionID] {
			t.Fatalf("recycled round: %+v", r.Items)
		}
		inRound[it.QuestionID] = true
	}
}

func TestTopicHintsAndSkip(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2006)
	r := p.start("movies", "easy")

	hint := func(kind, req string, want int) (m map[string]any) {
		e.must(want, "POST", fmt.Sprintf("/v1/rounds/%d/hint", r.RoundID), p.tok,
			map[string]string{"type": kind, "requestId": req}, &m)
		return m
	}
	var h struct {
		Removed []int   `json:"removed"`
		Wallet  walletT `json:"wallet"`
	}
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/hint", r.RoundID), p.tok,
		map[string]string{"type": "fifty", "requestId": "h1"}, &h)
	right := pickFor(p.b, r.Items[0], true)
	if len(h.Removed) != 2 || h.Removed[0] == h.Removed[1] || h.Removed[0] == right || h.Removed[1] == right || h.Wallet.Coins != 20 {
		t.Fatalf("fifty: %+v (right=%d)", h, right)
	}
	first := h.Removed
	// A retry costs nothing and removes the same two choices.
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/hint", r.RoundID), p.tok,
		map[string]string{"type": "fifty", "requestId": "h1"}, &h)
	if h.Wallet.Coins != 20 || fmt.Sprint(h.Removed) != fmt.Sprint(first) {
		t.Fatalf("retry: %+v", h)
	}
	hint("skip", "s0", 402) // 20 coins can't buy a 50-coin skip
	hint("telepathy", "x", 400)

	// Earn enough, then skip: no life lost, nothing earned, and the next question is up.
	for i := 0; i < 4; i++ {
		p.answer(r.RoundID, i, pickFor(p.b, r.Items[i], true))
	}
	before := p.wallet()
	if before.Coins < 50 {
		t.Fatalf("coins: %+v", before)
	}
	var s ansT
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/hint", r.RoundID), p.tok,
		map[string]string{"type": "skip", "requestId": "s1"}, &s)
	if s.Mark != "skipped" || s.CorrectPick != nil || s.Wallet.Coins != before.Coins-50 || s.Wallet.Lives != 5 {
		t.Fatalf("skip: %+v", s)
	}
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/hint", r.RoundID), p.tok,
		map[string]string{"type": "skip", "requestId": "s1"}, &s)
	if !s.Replayed || s.Wallet.Coins != before.Coins-50 {
		t.Fatalf("skip retry: %+v", s)
	}
	if a := p.answer(r.RoundID, 5, pickFor(p.b, r.Items[5], true)); a.Mark != "correct" {
		t.Fatalf("after the skip the next question is idx 5: %+v", a)
	}
}

func TestTopicDoubleCoins(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2007)
	r := p.start("ethiopia", "easy")

	var d struct {
		Coins   int     `json:"coins"`
		Doubled bool    `json:"doubled"`
		Wallet  walletT `json:"wallet"`
	}
	e.must(409, "POST", fmt.Sprintf("/v1/rounds/%d/double", r.RoundID), p.tok, map[string]string{"requestId": "d0"}, nil) // still open

	answers := p.playAll(r, true)
	sum := answers[len(answers)-1].Summary
	if sum == nil || sum.Coins == 0 {
		t.Fatalf("summary: %+v", sum)
	}
	before := p.wallet()
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/double", r.RoundID), p.tok, map[string]string{"requestId": "d1"}, &d)
	if !d.Doubled || d.Wallet.Coins != before.Coins+sum.Coins || d.Wallet.AdsLeft != before.AdsLeft-1 {
		t.Fatalf("double: %+v (before %+v, summary %+v)", d, before, sum)
	}
	// Once per round, however many times it is asked.
	e.must(200, "POST", fmt.Sprintf("/v1/rounds/%d/double", r.RoundID), p.tok, map[string]string{"requestId": "d2"}, &d)
	if d.Wallet.Coins != before.Coins+sum.Coins {
		t.Fatalf("doubled twice: %+v", d)
	}
}

func TestRoundsBelongToTheirPlayer(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 2008)
	other := e.telegramLogin(2009, "other")
	r := p.start("science", "auto")

	e.must(404, "POST", fmt.Sprintf("/v1/rounds/%d/answer", r.RoundID), other.AccessToken,
		map[string]any{"idx": 0, "pick": 0, "requestId": "x"}, nil)
	e.must(401, "GET", "/v1/topics", "", nil, nil)
	e.must(404, "POST", "/v1/rounds/abc/answer", p.tok, map[string]any{"idx": 0, "pick": 0, "requestId": "x"}, nil)
}

// Ten players in one category at once draw from the same few dozen questions and finish rounds that bring
// the next one with them. Every request must succeed (a deadlock would surface as a 500), and every
// question put in front of a player must be counted as an impression.
func TestTopicConcurrentPlayers(t *testing.T) {
	e := newEnv(t)
	e.seed()
	b := bank(t)
	const players, rounds = 10, 3
	toks := make([]string, players)
	for i := range toks {
		toks[i] = e.telegramLogin(int64(5000+i), "p").AccessToken
	}

	var wg sync.WaitGroup
	for i := range toks {
		wg.Add(1)
		go func(tok string) {
			defer wg.Done()
			var r roundT
			if st := e.call("POST", "/v1/topics/science/rounds", tok, map[string]string{"mode": "auto"}, &r); st != 200 {
				t.Errorf("start: status %d", st)
				return
			}
			for n := 0; n < rounds; n++ {
				var last ansT
				for k, it := range r.Items {
					body := map[string]any{"idx": r.Idx + k, "pick": pickFor(b, it, true), "requestId": fmt.Sprintf("r%d-%d", n, k)}
					if st := e.call("POST", fmt.Sprintf("/v1/rounds/%d/answer", r.RoundID), tok, body, &last); st != 200 {
						t.Errorf("round %d answer %d: status %d", n, k, st)
						return
					}
				}
				if last.Next == nil {
					t.Errorf("round %d: no next round", n)
					return
				}
				r = *last.Next
			}
		}(toks[i])
	}
	wg.Wait()
	if t.Failed() {
		return
	}

	// Each player was shown one round to start and one more after each finished round.
	var shown int
	if err := e.pool.QueryRow(t.Context(), `SELECT coalesce(sum(shown), 0) FROM question_stats`).Scan(&shown); err != nil {
		t.Fatal(err)
	}
	if want := players * (rounds + 1) * 10; shown != want {
		t.Fatalf("%d impressions counted, want %d", shown, want)
	}
}
