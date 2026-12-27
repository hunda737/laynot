package server

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"
)

// --- helpers ---------------------------------------------------------------------------------

type dAnswer struct {
	Mark   string `json:"mark"`
	Points int    `json:"points"`
	Pick   *int   `json:"pick"`
}

type dDuel struct {
	ID        string   `json:"id"`
	Questions []string `json:"questions"`
	Category  string   `json:"category"`
	Level     string   `json:"level"`
	Role      string   `json:"role"`
	Opponent  struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"opponent"`
	Status    string    `json:"status"`
	CreatedAt int64     `json:"createdAt"`
	UpdatedAt int64     `json:"updatedAt"`
	ExpiresAt int64     `json:"expiresAt"`
	Mine      []dAnswer `json:"mine"`
	Theirs    []dAnswer `json:"theirs"`
	Claimed   bool      `json:"claimed"`
	Coins     int       `json:"coins"`
	Share     *struct {
		Kind string `json:"kind"`
		Code string `json:"code"`
	} `json:"share"`
}

type dTurn struct {
	Pick *int `json:"pick"`
	Ms   int  `json:"ms"`
}

func pick(n int) *int { return &n }

// allRight is a turn that gets all five right, each answered in ms milliseconds.
func allRight(ms int) []dTurn {
	out := make([]dTurn, 5)
	for i := range out {
		out[i] = dTurn{Pick: pick(0), Ms: ms}
	}
	return out
}

// allWrong is a turn that gets all five wrong.
func allWrong() []dTurn {
	out := make([]dTurn, 5)
	for i := range out {
		out[i] = dTurn{Pick: pick(2), Ms: 1000}
	}
	return out
}

func (u *refUser) createDuel(want int, body map[string]any) (d dDuel, code string) {
	u.e.t.Helper()
	var raw struct {
		dDuel
		apiErr
	}
	u.e.must(want, "POST", "/v1/duels", u.tok(), body, &raw)
	return raw.dDuel, raw.Error.Code
}

func (u *refUser) challenge(friend *refUser) dDuel {
	u.e.t.Helper()
	d, _ := u.createDuel(201, map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"friendId": friend.code()}})
	return d
}

func (u *refUser) openChallenge() dDuel {
	u.e.t.Helper()
	d, _ := u.createDuel(201, map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"open": true}})
	return d
}

func (u *refUser) duels() []dDuel {
	var out struct {
		Duels []dDuel `json:"duels"`
	}
	u.e.must(200, "GET", "/v1/duels", u.tok(), nil, &out)
	return out.Duels
}

func (u *refUser) play(want int, id string, turn []dTurn) (d dDuel, code string) {
	u.e.t.Helper()
	var raw struct {
		dDuel
		apiErr
	}
	u.e.must(want, "POST", "/v1/duels/"+id+"/turn", u.tok(), map[string]any{"answers": turn}, &raw)
	return raw.dDuel, raw.Error.Code
}

func (u *refUser) claimDuel(want int, id string) (d dDuel, code string) {
	u.e.t.Helper()
	var raw struct {
		dDuel
		apiErr
	}
	u.e.must(want, "POST", "/v1/duels/"+id+"/claim", u.tok(), nil, &raw)
	return raw.dDuel, raw.Error.Code
}

func (u *refUser) joinDuel(want int, invite string) (d dDuel, code string) {
	u.e.t.Helper()
	var raw struct {
		dDuel
		apiErr
	}
	u.e.must(want, "POST", "/v1/duels/join", u.tok(), map[string]string{"invite": invite}, &raw)
	return raw.dDuel, raw.Error.Code
}

// duelEnv is an env with the question bank loaded and two players who are friends.
func duelEnv(t *testing.T) (e *env, a, b *refUser) {
	e = newEnv(t)
	e.seed()
	a, b = e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	a.addFriend(201, b.code())
	return e, a, b
}

// --- rules -----------------------------------------------------------------------------------

func TestDuelAuthRequired(t *testing.T) {
	e := newEnv(t)
	for _, r := range [][2]string{
		{"GET", "/v1/duels"}, {"POST", "/v1/duels"}, {"POST", "/v1/duels/join"}, {"POST", "/v1/duels/1/turn"}, {"POST", "/v1/duels/1/claim"},
		{"GET", "/v1/admin/duels"}, {"GET", "/v1/admin/duels/1"}, {"POST", "/v1/admin/duels/1/void"},
	} {
		e.must(401, r[0], r[1], "", nil, nil)
	}
	p := e.refUser(1, "Player")
	for _, r := range [][2]string{{"GET", "/v1/admin/duels"}, {"GET", "/v1/admin/duels/1"}} {
		e.must(403, r[0], r[1], p.tok(), nil, nil)
	}
}

func TestDuelAgainstAFriend(t *testing.T) {
	_, a, b := duelEnv(t)
	d := a.challenge(b)
	if len(d.Questions) != 5 || d.Role != "challenger" || d.Status != "yourTurn" || d.Opponent.Kind != "friend" || d.Opponent.ID != b.code() ||
		d.Opponent.Name != "Dawit" || d.Share != nil || d.Claimed || d.Coins != 0 || d.Mine != nil || d.Category != "mixed" || d.Level != "mixed" {
		t.Fatalf("created: %+v", d)
	}
	if d.ExpiresAt-d.CreatedAt != int64(48*time.Hour/time.Millisecond) {
		t.Fatalf("a duel lasts two days: %d", d.ExpiresAt-d.CreatedAt)
	}
	if seen := map[string]bool{}; len(d.Questions) > 0 {
		for _, q := range d.Questions {
			if seen[q] {
				t.Fatalf("duplicate question %s", q)
			}
			seen[q] = true
		}
	}
	list := b.duels() // a friend sees the challenge at once
	if len(list) != 1 || list[0].ID != d.ID || list[0].Role != "challenged" || list[0].Status != "yourTurn" || list[0].Opponent.Kind != "friend" || list[0].Opponent.Name != "Hana" {
		t.Fatalf("b's list: %+v", list)
	}
	if !slices.Equal(list[0].Questions, d.Questions) {
		t.Fatal("both players play the same questions in the same order")
	}
}

func TestDuelCreateRefusals(t *testing.T) {
	_, a, b := duelEnv(t)
	stranger := a.e.refUser(3, "Sara")
	friend := map[string]any{"friendId": b.code()}
	for name, c := range map[string]struct {
		body   map[string]any
		status int
		code   string
	}{
		"neither":          {map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{}}, 400, "opponent_invalid"},
		"both":             {map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"friendId": b.code(), "open": true}}, 400, "opponent_invalid"},
		"not a friend":     {map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"friendId": stranger.code()}}, 404, "unknown_friend"},
		"nobody's code":    {map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"friendId": "zzzzzzzz"}}, 404, "unknown_friend"},
		"unknown category": {map[string]any{"category": "nope", "level": "mixed", "opponent": friend}, 400, "category_invalid"},
		"unknown level":    {map[string]any{"category": "mixed", "level": "impossible", "opponent": friend}, 400, "level_invalid"},
	} {
		if _, code := a.createDuel(c.status, c.body); code != c.code {
			t.Errorf("%s: code %q, want %q", name, code, c.code)
		}
	}
}

func TestDuelNeverUsesTodaysDailyQuestions(t *testing.T) {
	e, a, b := duelEnv(t)
	daily := e.approvedDay(t, e.editor(t, 9001), "2026-11-26")
	for range 12 {
		d := a.challenge(b)
		for _, q := range d.Questions {
			if slices.Contains(daily, q) {
				t.Fatalf("a duel was dealt %s, which is in today's Daily Challenge", q)
			}
		}
	}
}

func TestDuelCategoryAndLevelAreHonoured(t *testing.T) {
	e, a, b := duelEnv(t)
	var raw struct {
		Categories []struct {
			ID       string `json:"id"`
			Servable int    `json:"servable"`
		} `json:"categories"`
	}
	e.must(200, "GET", "/v1/categories", a.tok(), nil, &raw)
	cat := ""
	for _, c := range raw.Categories {
		if c.Servable >= 5 {
			cat = c.ID
			break
		}
	}
	if cat == "" {
		t.Skip("no category with five questions in the seed")
	}
	d, _ := a.createDuel(201, map[string]any{"category": cat, "level": "mixed", "opponent": map[string]any{"friendId": b.code()}})
	if d.Category != cat {
		t.Fatalf("category %q", d.Category)
	}
	var n int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM questions WHERE id = ANY($1) AND category_id = $2`, d.Questions, cat).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 5 {
		t.Fatalf("%d of 5 questions are in %s", n, cat)
	}
}

func TestDuelNotEnoughQuestions(t *testing.T) {
	e, a, b := duelEnv(t)
	e.exec(`UPDATE questions SET status = 'retired'`)
	if _, code := a.createDuel(409, map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"friendId": b.code()}}); code != "not_enough_questions" {
		t.Fatalf("code %q", code)
	}
}

func TestDuelActiveLimit(t *testing.T) {
	_, a, b := duelEnv(t)
	for range 20 {
		a.challenge(b)
	}
	if _, code := a.createDuel(409, map[string]any{"category": "mixed", "level": "mixed", "opponent": map[string]any{"friendId": b.code()}}); code != "duel_limit" {
		t.Fatalf("21st duel: %q", code)
	}
}

// --- turns -----------------------------------------------------------------------------------

func TestDuelTurnsScoreOnTheServerAndHideTheOpponentUntilYouHavePlayed(t *testing.T) {
	_, a, b := duelEnv(t)
	d := a.challenge(b)

	mixed := []dTurn{{pick(0), 0}, {pick(0), 15000}, {pick(0), 7500}, {pick(1), 100}, {nil, 15000}}
	got, _ := a.play(200, d.ID, mixed)
	want := []dAnswer{{"correct", 150, pick(0)}, {"correct", 100, pick(0)}, {"correct", 125, pick(0)}, {"wrong", 0, pick(1)}, {"timeout", 0, nil}}
	if len(got.Mine) != 5 || got.Theirs != nil || got.Status != "waiting" {
		t.Fatalf("after a's turn: %+v", got)
	}
	for i, w := range want {
		g := got.Mine[i]
		if g.Mark != w.Mark || g.Points != w.Points || (g.Pick == nil) != (w.Pick == nil) || (g.Pick != nil && *g.Pick != *w.Pick) {
			t.Fatalf("answer %d: %+v, want %+v", i, g, w)
		}
	}

	// b hasn't played, so b sees nothing of a's answers.
	if v := b.duels()[0]; v.Mine != nil || v.Theirs != nil || v.Status != "yourTurn" {
		t.Fatalf("b before playing: %+v", v)
	}
	done, _ := b.play(200, d.ID, allRight(15000))
	if done.Status != "finished" || len(done.Mine) != 5 || len(done.Theirs) != 5 || done.Theirs[0].Points != 150 {
		t.Fatalf("b after playing: %+v", done)
	}
	if v := a.duels()[0]; v.Status != "finished" || len(v.Theirs) != 5 || v.Theirs[0].Points != 100 {
		t.Fatalf("a's view of the finished duel: %+v", v)
	}
}

func TestDuelOpponentAnswersStayHiddenWhileTheyHaveNotPlayed(t *testing.T) {
	_, a, b := duelEnv(t)
	d := a.challenge(b)
	b.play(200, d.ID, allRight(1000)) // the challenged plays first this time
	if v := a.duels()[0]; v.Mine != nil || v.Theirs != nil {
		t.Fatalf("a hasn't played yet and must see nothing: %+v", v)
	}
	got, _ := a.play(200, d.ID, allWrong())
	if len(got.Theirs) != 5 {
		t.Fatalf("a sees b's answers once a has played: %+v", got)
	}
}

func TestDuelTurnRefusals(t *testing.T) {
	e, a, b := duelEnv(t)
	c := e.refUser(3, "Sara")
	d := a.challenge(b)

	for name, turn := range map[string][]dTurn{
		"too few":       allRight(1000)[:4],
		"too many":      append(allRight(1000), dTurn{pick(0), 1}),
		"none":          nil,
		"pick too big":  {{pick(4), 1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}},
		"negative pick": {{pick(-1), 1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}},
		"negative ms":   {{pick(0), -1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}},
		"absurd ms":     {{pick(0), 99_999_999}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}, {pick(0), 1}},
	} {
		if _, code := a.play(400, d.ID, turn); code != "bad_turn" {
			t.Errorf("%s: code %q", name, code)
		}
	}
	if v := a.duels()[0]; v.Status != "yourTurn" || v.Mine != nil {
		t.Fatalf("a refused turn must not count as played: %+v", v)
	}

	a.play(200, d.ID, allRight(1000))
	if _, code := a.play(409, d.ID, allRight(1)); code != "already_played" {
		t.Fatalf("replay: %q", code)
	}
	c.play(404, d.ID, allRight(1000)) // not in the duel
	a.play(404, "999", allRight(1000))
	a.play(404, "abc", allRight(1000))
}

func TestDuelOpenChallengeCanBePlayedBeforeAnyoneAccepts(t *testing.T) {
	e, a, _ := duelEnv(t)
	c := e.refUser(3, "Sara")
	d := a.openChallenge()
	if d.Opponent.Kind != "open" || d.Share == nil || d.Share.Kind != "challenge" || len(d.Share.Code) != 8 || d.Share.Code == d.ID {
		t.Fatalf("open challenge: %+v", d)
	}
	a.play(200, d.ID, allRight(2000))
	c.play(404, d.ID, allRight(2000)) // hasn't joined: not hers yet
	got, _ := c.joinDuel(200, d.Share.Code)
	if got.ID != d.ID || got.Role != "challenged" || got.Status != "yourTurn" || got.Opponent.Kind != "player" || got.Opponent.Name != "Hana" || got.Share != nil {
		t.Fatalf("joined: %+v", got)
	}
	if v := a.duels()[0]; v.Opponent.Kind != "player" || v.Opponent.Name != "Sara" || v.Share != nil {
		t.Fatalf("a after c joined: %+v", v)
	}
}

func TestDuelJoinRefusals(t *testing.T) {
	e, a, _ := duelEnv(t)
	c, dd := e.refUser(3, "Sara"), e.refUser(4, "Zed")
	d := a.openChallenge()
	inv := d.Share.Code

	if _, code := a.joinDuel(409, inv); code != "own" {
		t.Fatalf("own: %q", code)
	}
	if _, code := c.joinDuel(400, "no"); code != "bad_invite" {
		t.Fatalf("malformed: %q", code)
	}
	if _, code := c.joinDuel(404, "zzzzzzzz"); code != "not_found" {
		t.Fatalf("unknown: %q", code)
	}
	c.joinDuel(200, inv)
	if _, code := c.joinDuel(409, inv); code != "already" {
		t.Fatalf("again: %q", code)
	}
	if _, code := dd.joinDuel(409, inv); code != "taken" {
		t.Fatalf("second to accept: %q", code)
	}
}

func TestDuelOnlyOneConcurrentAcceptWins(t *testing.T) {
	e, a, _ := duelEnv(t)
	d := a.openChallenge()
	var users []*refUser
	for i := range 6 {
		users = append(users, e.refUser(int64(10+i), fmt.Sprintf("P%d", i)))
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	wins := 0
	for _, u := range users {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if e.call("POST", "/v1/duels/join", u.tok(), map[string]string{"invite": d.Share.Code}, nil) == 200 {
				mu.Lock()
				wins++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("%d players took the same open challenge", wins)
	}
}

func TestDuelExpiry(t *testing.T) {
	e, a, b := duelEnv(t)
	waiting := a.challenge(b)
	open := a.openChallenge()
	done := a.challenge(b)
	a.play(200, done.ID, allRight(1000))
	b.play(200, done.ID, allWrong())

	e.advance(49 * time.Hour)
	a, b = e.refUser(1, "Hana"), e.refUser(2, "Dawit") // the tokens expired with the clock

	if _, code := a.play(410, waiting.ID, allRight(1000)); code != "duel_expired" {
		t.Fatalf("turn after expiry: %q", code)
	}
	c := e.refUser(3, "Sara")
	if _, code := c.joinDuel(410, open.Share.Code); code != "duel_expired" {
		t.Fatalf("join after expiry: %q", code)
	}
	// Expired duels drop out of lists; a finished one stays, whatever its age.
	for _, u := range []*refUser{a, b} {
		list := u.duels()
		if len(list) != 1 || list[0].ID != done.ID || list[0].Status != "finished" {
			t.Fatalf("list after expiry: %+v", list)
		}
	}
	// A finished duel can still be claimed.
	a.claimDuel(200, done.ID)
}

// --- claiming --------------------------------------------------------------------------------

func TestDuelClaimPaysOnceByOutcome(t *testing.T) {
	e, a, b := duelEnv(t)
	d := a.challenge(b)

	if _, code := a.claimDuel(409, d.ID); code != "not_finished" {
		t.Fatalf("claim before playing: %q", code)
	}
	a.play(200, d.ID, allRight(1000))
	if _, code := a.claimDuel(409, d.ID); code != "not_finished" {
		t.Fatalf("claim before the opponent plays: %q", code)
	}
	b.play(200, d.ID, allWrong())

	won, _ := a.claimDuel(200, d.ID)
	lost, _ := b.claimDuel(200, d.ID)
	if !won.Claimed || won.Coins != 30 || !lost.Claimed || lost.Coins != 5 {
		t.Fatalf("win %+v / loss %+v", won, lost)
	}
	again, _ := a.claimDuel(200, d.ID)
	if !again.Claimed || again.Coins != 30 {
		t.Fatalf("a repeat claim: %+v", again)
	}
	if a.coins() != 80 || b.coins() != 55 {
		t.Fatalf("balances: winner %d (want 80), loser %d (want 55)", a.coins(), b.coins())
	}
	if rows, coins, _ := e.ledger(a.User.ID, "duel"); rows != 1 || coins != 30 {
		t.Fatalf("winner ledger: %d rows %d coins", rows, coins)
	}
	if v := a.duels()[0]; !v.Claimed || v.Coins != 30 {
		t.Fatalf("list shows the claim: %+v", v)
	}
}

func TestDuelDrawPaysBothHalf(t *testing.T) {
	_, a, b := duelEnv(t)
	d := a.challenge(b)
	a.play(200, d.ID, allRight(3000))
	b.play(200, d.ID, allRight(3000))
	x, _ := a.claimDuel(200, d.ID)
	y, _ := b.claimDuel(200, d.ID)
	if x.Coins != 15 || y.Coins != 15 {
		t.Fatalf("a draw pays 15 each: %d %d", x.Coins, y.Coins)
	}
}

func TestDuelClaimRefusals(t *testing.T) {
	e, a, b := duelEnv(t)
	c := e.refUser(3, "Sara")
	d := a.challenge(b)
	a.play(200, d.ID, allRight(1000))
	b.play(200, d.ID, allRight(2000))
	c.claimDuel(404, d.ID)
	a.claimDuel(404, "999")
	a.claimDuel(404, "abc")
}

func TestDuelConcurrentClaimsPayOnce(t *testing.T) {
	e, a, b := duelEnv(t)
	d := a.challenge(b)
	a.play(200, d.ID, allRight(1000))
	b.play(200, d.ID, allWrong())
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			e.call("POST", "/v1/duels/"+d.ID+"/claim", a.tok(), nil, nil)
		}()
	}
	wg.Wait()
	if rows, coins, _ := e.ledger(a.User.ID, "duel"); rows != 1 || coins != 30 {
		t.Fatalf("%d ledger rows, %d coins", rows, coins)
	}
	if a.coins() != 80 {
		t.Fatalf("balance %d", a.coins())
	}
}

// --- staff -----------------------------------------------------------------------------------

type dAdminDuel struct {
	ID              string  `json:"id"`
	Status          string  `json:"status"`
	ChallengerID    int64   `json:"challengerId"`
	ChallengerName  *string `json:"challengerName"`
	OpponentID      *int64  `json:"opponentId"`
	OpponentName    *string `json:"opponentName"`
	ChallengerScore *int    `json:"challengerScore"`
	OpponentScore   *int    `json:"opponentScore"`
	WinnerID        *int64  `json:"winnerId"`
	FinishedAt      *string `json:"finishedAt"`
}

type dAdminList struct {
	Duels []dAdminDuel `json:"duels"`
	Total int          `json:"total"`
}

type dAdminDetail struct {
	Duel              dAdminDuel `json:"duel"`
	Questions         []string   `json:"questions"`
	ChallengerAnswers []struct {
		Mark   string
		Points int
	} `json:"challengerAnswers"`
	OpponentAnswers []struct {
		Mark   string
		Points int
	} `json:"opponentAnswers"`
	VoidNote *string `json:"voidNote"`
}

func (e *env) adminDuels(tok, query string) dAdminList {
	e.t.Helper()
	var l dAdminList
	e.must(200, "GET", "/v1/admin/duels"+query, tok, nil, &l)
	return l
}

func TestAdminDuelListStatusesAndSearch(t *testing.T) {
	e, a, b := duelEnv(t)
	admin := e.admin(900)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")

	finished := a.challenge(b)
	a.play(200, finished.ID, allRight(1000))
	b.play(200, finished.ID, allWrong())
	waiting := a.challenge(b)
	open := a.openChallenge()
	voided := a.challenge(b)
	e.must(200, "POST", "/v1/admin/duels/"+voided.ID+"/void", admin.tok(), map[string]string{"note": "test"}, nil)
	expired := a.challenge(b)
	e.exec(`UPDATE duels SET expires_at = created_at - interval '1 hour' WHERE id = $1`, expired.ID)

	byStatus := map[string]string{}
	for _, d := range e.adminDuels(ed.AccessToken, "").Duels { // an editor may read
		byStatus[d.ID] = d.Status
	}
	want := map[string]string{finished.ID: "finished", waiting.ID: "waiting", open.ID: "open", voided.ID: "voided", expired.ID: "expired"}
	for id, st := range want {
		if byStatus[id] != st {
			t.Errorf("duel %s is %q, want %q", id, byStatus[id], st)
		}
	}
	for st, id := range map[string]string{"finished": finished.ID, "waiting": waiting.ID, "open": open.ID, "voided": voided.ID, "expired": expired.ID} {
		got := e.adminDuels(admin.tok(), "?status="+st)
		if len(got.Duels) != 1 || got.Duels[0].ID != id || got.Total != 1 {
			t.Errorf("status %s: %+v", st, got)
		}
	}
	got := e.adminDuels(admin.tok(), "?status=finished").Duels[0]
	if got.ChallengerScore == nil || *got.ChallengerScore != 735 /* five answers at 100+47 */ || got.OpponentScore == nil || *got.OpponentScore != 0 ||
		got.WinnerID == nil || *got.WinnerID != a.User.ID || got.FinishedAt == nil || got.ChallengerName == nil || *got.ChallengerName != "Hana" {
		t.Fatalf("finished row: %+v", got)
	}
	if o := e.adminDuels(admin.tok(), "?status=open").Duels[0]; o.OpponentID != nil || o.OpponentName != nil || o.ChallengerScore != nil || o.WinnerID != nil {
		t.Fatalf("open row: %+v", o)
	}
	if got := e.adminDuels(admin.tok(), "?q=dawit"); got.Total != 4 { // every duel with Dawit as opponent (not the open one)
		t.Fatalf("name search: %d", got.Total)
	}
	if got := e.adminDuels(admin.tok(), fmt.Sprintf("?q=%d", b.User.ID)); got.Total != 4 {
		t.Fatalf("id search: %d", got.Total)
	}
	if got := e.adminDuels(admin.tok(), "?q=nobody"); got.Duels == nil || len(got.Duels) != 0 {
		t.Fatalf("empty must be []: %+v", got)
	}
}

func TestAdminDuelDetail(t *testing.T) {
	e, a, b := duelEnv(t)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")
	d := a.challenge(b)
	a.play(200, d.ID, allRight(1000))

	var det dAdminDetail
	e.must(200, "GET", "/v1/admin/duels/"+d.ID, ed.AccessToken, nil, &det)
	if !slices.Equal(det.Questions, d.Questions) || len(det.ChallengerAnswers) != 5 || det.ChallengerAnswers[0].Mark != "correct" || det.OpponentAnswers != nil || det.VoidNote != nil || det.Duel.Status != "waiting" {
		t.Fatalf("detail: %+v", det)
	}
	for _, id := range []string{"999", "abc"} {
		var out apiErr
		e.must(404, "GET", "/v1/admin/duels/"+id, ed.AccessToken, nil, &out)
		if out.Error.Code != "duel_not_found" {
			t.Fatalf("missing duel %q: %q", id, out.Error.Code)
		}
	}
}

func TestAdminDuelVoidTakesBackCoinsAndStopsPlay(t *testing.T) {
	e, a, b := duelEnv(t)
	admin := e.admin(900)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")
	d := a.challenge(b)
	a.play(200, d.ID, allRight(1000))
	b.play(200, d.ID, allWrong())
	a.claimDuel(200, d.ID)
	b.claimDuel(200, d.ID)
	e.exec(`UPDATE wallets SET coins = 2 WHERE user_id = $1`, b.User.ID) // b has spent most of the 5 coins
	path := "/v1/admin/duels/" + d.ID + "/void"

	e.must(403, "POST", path, ed.AccessToken, map[string]string{"note": "x"}, nil)
	var out apiErr
	e.must(400, "POST", path, admin.tok(), map[string]string{"note": " "}, &out)
	if out.Error.Code != "note_invalid" {
		t.Fatalf("note: %q", out.Error.Code)
	}
	e.must(404, "POST", "/v1/admin/duels/999/void", admin.tok(), map[string]string{"note": "x"}, &out)
	if out.Error.Code != "duel_not_found" {
		t.Fatalf("missing: %q", out.Error.Code)
	}

	var det dAdminDetail
	e.must(200, "POST", path, admin.tok(), map[string]string{"note": "Collusion"}, &det)
	if det.Duel.Status != "voided" || det.VoidNote == nil || *det.VoidNote != "Collusion" {
		t.Fatalf("voided: %+v", det)
	}
	if a.coins() != 50 || b.coins() != 0 { // a: 80-30; b: 2 left, so only 2 can come back
		t.Fatalf("balances after void: %d (want 50), %d (want 0)", a.coins(), b.coins())
	}
	if rows, coins, _ := e.ledger(a.User.ID, "duel_void"); rows != 1 || coins != -30 {
		t.Fatalf("void ledger: %d rows %d coins", rows, coins)
	}
	e.must(409, "POST", path, admin.tok(), map[string]string{"note": "again"}, &out)
	if out.Error.Code != "duel_voided" {
		t.Fatalf("second void: %q", out.Error.Code)
	}
	// Cancelled: nothing more to play or claim, and it leaves the lists.
	if _, code := a.claimDuel(409, d.ID); code != "duel_voided" {
		t.Fatalf("claim: %q", code)
	}
	if len(a.duels()) != 0 || len(b.duels()) != 0 {
		t.Fatal("a voided duel is still listed")
	}
	// A voided duel that was never claimed pays nothing.
	other := a.challenge(b)
	e.must(200, "POST", "/v1/admin/duels/"+other.ID+"/void", admin.tok(), map[string]string{"note": "spam"}, nil)
	if _, code := a.play(409, other.ID, allRight(1000)); code != "duel_voided" {
		t.Fatalf("turn on a voided duel: %q", code)
	}
	if a.coins() != 50 {
		t.Fatalf("voiding an unclaimed duel changed coins: %d", a.coins())
	}
}

func TestDuelAuditTrail(t *testing.T) {
	e, a, b := duelEnv(t)
	admin := e.admin(900)
	c := e.refUser(3, "Sara")
	open := a.openChallenge()
	c.joinDuel(200, open.Share.Code)
	a.play(200, open.ID, allRight(1000))
	c.play(200, open.ID, allWrong())
	a.claimDuel(200, open.ID)
	e.must(200, "POST", "/v1/admin/duels/"+open.ID+"/void", admin.tok(), map[string]string{"note": "checked"}, nil)
	_ = b

	rows, err := e.pool.Query(context.Background(), `SELECT action, actor_id, note FROM duel_events WHERE duel_id = $1 ORDER BY id`, open.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var action, note string
		var actor *int64
		if err := rows.Scan(&action, &actor, &note); err != nil {
			t.Fatal(err)
		}
		if actor == nil {
			t.Fatalf("%s has no actor", action)
		}
		if action == "voided" && (*actor != admin.User.ID || note != "checked") {
			t.Fatalf("void event: %d %q", *actor, note)
		}
		got = append(got, action)
	}
	if fmt.Sprint(got) != fmt.Sprint([]string{"created", "joined", "played", "played", "claimed", "voided"}) {
		t.Fatalf("events: %v", got)
	}
}
