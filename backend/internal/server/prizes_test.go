package server

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"laynot/backend/internal/question"
)

// Response shapes, declared here so the tests read the wire format rather than the Go types.
type prizeRow struct {
	ID         int64   `json:"id"`
	WeekStart  string  `json:"weekStart"`
	Place      int     `json:"place"`
	UserID     int64   `json:"userId"`
	Name       string  `json:"name"`
	Amount     int     `json:"amount"`
	SponsorID  *int64  `json:"sponsorId"`
	Rank       int     `json:"rank"`
	Score      int     `json:"score"`
	DaysPlayed int     `json:"daysPlayed"`
	Status     string  `json:"status"`
	Claimed    bool    `json:"claimed"`
	ClaimPhone *string `json:"claimPhone"`
	PaidBy     *int64  `json:"paidBy"`
	PaidByName *string `json:"paidByName"`
	PaidNote   string  `json:"paidNote"`
}

type skippedRow struct {
	UserID     int64    `json:"userId"`
	Name       string   `json:"name"`
	Rank       int      `json:"rank"`
	DaysPlayed int      `json:"daysPlayed"`
	Reasons    []string `json:"reasons"`
}

type eventRow struct {
	ID        int64   `json:"id"`
	PrizeID   *int64  `json:"prizeId"`
	Action    string  `json:"action"`
	ActorID   *int64  `json:"actorId"`
	ActorName *string `json:"actorName"`
	Note      string  `json:"note"`
}

type sponsorRow struct {
	ID      int64    `json:"id"`
	Name    string   `json:"name"`
	Color   string   `json:"color"`
	Active  bool     `json:"active"`
	Phones  []string `json:"phones"`
	LogoURL string   `json:"logoUrl"`
	Tagline struct {
		En string `json:"en"`
		Am string `json:"am"`
	} `json:"tagline"`
}

type weekView struct {
	WeekStart string       `json:"weekStart"`
	WeekEnd   string       `json:"weekEnd"`
	Final     bool         `json:"final"`
	Settled   bool         `json:"settled"`
	SettledBy *int64       `json:"settledBy"`
	Sponsor   *sponsorRow  `json:"sponsor"`
	Assigned  bool         `json:"assigned"`
	Amounts   []int        `json:"amounts"`
	Winners   []prizeRow   `json:"winners"`
	Skipped   []skippedRow `json:"skipped"`
	Events    []eventRow   `json:"events"`
}

type myPrize struct {
	ID         int64       `json:"id"`
	WeekStart  string      `json:"weekStart"`
	Place      int         `json:"place"`
	Amount     int         `json:"amount"`
	Sponsor    *sponsorRow `json:"sponsor"`
	Status     string      `json:"status"`
	ClaimPhone *string     `json:"claimPhone"`
}

type lastWeekView struct {
	WeekStart string      `json:"weekStart"`
	Settled   bool        `json:"settled"`
	Sponsor   *sponsorRow `json:"sponsor"`
	Amounts   []int       `json:"amounts"`
	Winners   []struct {
		Place  int    `json:"place"`
		Name   string `json:"name"`
		Score  int    `json:"score"`
		Amount int    `json:"amount"`
		Status string `json:"status"`
		Me     bool   `json:"me"`
	} `json:"winners"`
	Me *myPrize `json:"me"`
}

type currentView struct {
	WeekStart   string      `json:"weekStart"`
	WeekEnd     string      `json:"weekEnd"`
	Sponsor     *sponsorRow `json:"sponsor"`
	Amounts     []int       `json:"amounts"`
	MinDays     int         `json:"minDays"`
	Eligibility struct {
		SignedUp   bool `json:"signedUp"`
		Adult      bool `json:"adult"`
		EnoughDays bool `json:"enoughDays"`
		DaysPlayed int  `json:"daysPlayed"`
		Eligible   bool `json:"eligible"`
	} `json:"eligibility"`
	Claimable []myPrize `json:"claimable"`
}

type weekSummary struct {
	WeekStart   string  `json:"weekStart"`
	Final       bool    `json:"final"`
	Settled     bool    `json:"settled"`
	SponsorName *string `json:"sponsorName"`
	Winners     int     `json:"winners"`
	Claimed     int     `json:"claimed"`
	Paid        int     `json:"paid"`
	TotalAmount int     `json:"totalAmount"`
}

const (
	prizeWeek = "2026-11-16" // the last full week before the test clock's Thursday 2026-11-26
	weekAdmin = "/v1/admin/prizes/weeks/"
)

// prizeWorld is a test environment with an admin and an editor, and helpers to seed a week of play.
type prizeWorld struct {
	*env
	t        *testing.T
	admin    string
	adminID  int64
	editor   string
	editorID int64
	nextTG   int64
}

func newPrizeWorld(t *testing.T) *prizeWorld {
	t.Helper()
	e := newEnv(t)
	w := &prizeWorld{env: e, t: t, nextTG: 7000}
	a := e.telegramLogin(7100, "admin")
	e.promote(a.User.ID, "admin")
	w.admin, w.adminID = a.AccessToken, a.User.ID
	ed := e.telegramLogin(7101, "editor")
	e.promote(ed.User.ID, "editor")
	w.editor, w.editorID = ed.AccessToken, ed.User.ID
	return w
}

// player signs a player in, and declares them an adult if asked.
func (w *prizeWorld) player(name string, adult bool) (string, int64) {
	w.t.Helper()
	w.nextTG++
	s := w.telegramLogin(w.nextTG, name)
	if adult {
		w.exec(`UPDATE users SET adult = true WHERE id = $1`, s.User.ID)
	}
	return s.AccessToken, s.User.ID
}

func (w *prizeWorld) exec(sql string, args ...any) {
	w.t.Helper()
	if _, err := w.pool.Exec(context.Background(), sql, args...); err != nil {
		w.t.Fatal(err)
	}
}

// finish records a finished daily attempt straight in the table; playing whole days isn't the point here.
func (w *prizeWorld) finish(userID int64, day string, score, totalMs int) {
	w.t.Helper()
	w.exec(`INSERT INTO daily_attempts (user_id, day, finished_at, score, correct, total_ms, flagged)
		VALUES ($1, $2::text::date, now(), $3, $3 / 10, $4, false)`, userID, day, score, totalMs)
}

// days plays n days of a week, one score each.
func (w *prizeWorld) days(userID int64, week string, n, score, totalMs int) {
	for i := 0; i < n; i++ {
		w.finish(userID, question.AddDays(week, i), score, totalMs)
	}
}

type cast struct {
	tok map[string]string
	id  map[string]int64
}

// seedWeek plays prizeWeek so that the standings are, best first:
//
//	1 chala    2200  adult, but only 2 days             -> skipped: too_few_days
//	2 girma    2000  adult, 4 days, no display name     -> skipped: no_name   (faster than bekele)
//	3 bekele   2000  7 days, hasn't declared an adult   -> skipped: not_adult
//	4 ayele    1500  eligible                           -> first prize
//	5 eshete   1400  eligible                           -> second prize
//	6 dawit    1200  eligible, exactly 3 days           -> third prize
//	7 fikir     900  eligible, below the prizes
//	- hana          banned: not in the standings at all
func (w *prizeWorld) seedWeek() cast {
	c := cast{tok: map[string]string{}, id: map[string]int64{}}
	add := func(name string, adult bool) int64 {
		tok, id := w.player(name, adult)
		c.tok[name], c.id[name] = tok, id
		return id
	}
	w.days(add("chala", true), prizeWeek, 2, 1100, 10_000)
	g := add("girma", true)
	w.days(g, prizeWeek, 4, 500, 5_000)
	w.exec(`UPDATE users SET display_name = '' WHERE id = $1`, g)
	w.days(add("bekele", false), prizeWeek, 7, 400, 10_000)
	w.days(add("ayele", true), prizeWeek, 5, 300, 9_000)
	w.days(add("eshete", true), prizeWeek, 4, 350, 9_000)
	w.days(add("dawit", true), prizeWeek, 3, 400, 9_000)
	w.days(add("fikir", true), prizeWeek, 3, 300, 9_000)
	h := add("hana", true)
	w.days(h, prizeWeek, 5, 900, 5_000)
	w.exec(`UPDATE users SET status = 'banned' WHERE id = $1`, h)
	return c
}

func (w *prizeWorld) settle(week string) weekView {
	w.t.Helper()
	var v weekView
	w.must(200, "POST", weekAdmin+week+"/settle", w.admin, nil, &v)
	return v
}

func (w *prizeWorld) view(tok, week string) weekView {
	w.t.Helper()
	var v weekView
	w.must(200, "GET", weekAdmin+week, tok, nil, &v)
	return v
}

func winnerOf(v weekView, name string) prizeRow {
	for _, p := range v.Winners {
		if p.Name == name {
			return p
		}
	}
	return prizeRow{}
}

func countEvents(v weekView, action string) int {
	n := 0
	for _, e := range v.Events {
		if e.Action == action {
			n++
		}
	}
	return n
}

func TestPrizeSettleChoosesEligibleWinners(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()

	// Nothing is settled yet, and a week that isn't over can't be.
	before := w.view(w.editor, prizeWeek)
	if before.Settled || !before.Final || len(before.Winners) != 0 {
		t.Fatalf("unsettled week: %+v", before)
	}
	w.must(409, "POST", weekAdmin+"2026-11-23/settle", w.admin, nil, nil) // this week
	w.must(400, "POST", weekAdmin+"2026-10-19/settle", w.admin, nil, nil) // before the game launched
	w.must(400, "POST", weekAdmin+"nonsense/settle", w.admin, nil, nil)

	v := w.settle(prizeWeek)
	if !v.Settled || v.SettledBy == nil || *v.SettledBy != w.adminID {
		t.Fatalf("settled by the admin: %+v", v)
	}
	if len(v.Winners) != 3 {
		t.Fatalf("winners: %+v", v.Winners)
	}
	want := []struct {
		name          string
		place, amount int
		score, days   int
	}{{"ayele", 1, 3000, 1500, 5}, {"eshete", 2, 1500, 1400, 4}, {"dawit", 3, 750, 1200, 3}}
	for i, x := range want {
		g := v.Winners[i]
		if g.Name != x.name || g.Place != x.place || g.Amount != x.amount || g.Score != x.score || g.DaysPlayed != x.days ||
			g.UserID != c.id[x.name] || g.Status != "awarded" || g.Claimed || g.ClaimPhone != nil {
			t.Fatalf("winner %d: got %+v, want %+v", i, g, x)
		}
	}
	// The skipped players are the ones ranked above the last winner, with their reasons. Fikir ranked
	// below the winners and hana is banned, so neither is listed.
	wantSkipped := []struct {
		name    string
		rank    int
		reasons []string
	}{
		{"chala", 1, []string{"too_few_days"}},
		{"girma", 2, []string{"no_name"}},
		{"bekele", 3, []string{"not_adult"}},
	}
	if len(v.Skipped) != len(wantSkipped) {
		t.Fatalf("skipped: %+v", v.Skipped)
	}
	for i, x := range wantSkipped {
		g := v.Skipped[i]
		if g.UserID != c.id[x.name] || g.Rank != x.rank || fmt.Sprint(g.Reasons) != fmt.Sprint(x.reasons) {
			t.Fatalf("skipped %d: got %+v, want %+v", i, g, x)
		}
	}
	if countEvents(v, "settled") != 1 || v.Events[0].ActorID == nil || *v.Events[0].ActorID != w.adminID {
		t.Fatalf("events: %+v", v.Events)
	}
	if v.Amounts[0] != 3000 || v.Amounts[1] != 1500 || v.Amounts[2] != 750 {
		t.Fatalf("amounts: %v", v.Amounts)
	}

	// Settling again changes nothing: the same winners, still one prize each, still one settled event.
	again := w.settle(prizeWeek)
	if len(again.Winners) != 3 || countEvents(again, "settled") != 1 || again.Winners[0].ID != v.Winners[0].ID {
		t.Fatalf("a second settle changed the week: %+v", again)
	}
	var rows int
	_ = w.pool.QueryRow(context.Background(), `SELECT count(*) FROM weekly_prizes`).Scan(&rows)
	if rows != 3 {
		t.Fatalf("%d prize rows", rows)
	}
}

func TestPrizeDeadHeatForTheLastPrizeGoesToTheEarlierAccount(t *testing.T) {
	w := newPrizeWorld(t)
	// Four identical weeks: same score, same time, so they share rank 1 and only three can win.
	var ids []int64
	for _, n := range []string{"one", "two", "three", "four"} {
		_, id := w.player(n, true)
		w.days(id, prizeWeek, 3, 500, 9_000)
		ids = append(ids, id)
	}
	v := w.settle(prizeWeek)
	if len(v.Winners) != 3 {
		t.Fatalf("winners: %+v", v.Winners)
	}
	for i, p := range v.Winners {
		if p.UserID != ids[i] || p.Rank != 1 || p.Place != i+1 {
			t.Fatalf("place %d: %+v (want user %d, shared rank 1)", i+1, p, ids[i])
		}
	}
	if len(v.Skipped) != 0 {
		t.Fatalf("the player who lost the tie wasn't ineligible: %+v", v.Skipped)
	}
}

func TestPrizeFewerEligiblePlayersThanPrizes(t *testing.T) {
	w := newPrizeWorld(t)
	_, a := w.player("solo", true)
	w.days(a, prizeWeek, 3, 500, 9_000)
	_, b := w.player("minor", false)
	w.days(b, prizeWeek, 7, 500, 9_000)
	v := w.settle(prizeWeek)
	if len(v.Winners) != 1 || v.Winners[0].Name != "solo" || v.Winners[0].Place != 1 {
		t.Fatalf("winners: %+v", v.Winners)
	}
	if len(v.Skipped) != 1 || v.Skipped[0].Name != "minor" {
		t.Fatalf("skipped: %+v", v.Skipped)
	}

	// A week nobody played settles with no winners.
	empty := w.settle("2026-11-09")
	if !empty.Settled || len(empty.Winners) != 0 || len(empty.Skipped) != 0 {
		t.Fatalf("an empty week: %+v", empty)
	}
}

func TestPrizeLazySettleOnFirstRead(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()

	// Before anyone reads, nothing is settled.
	if w.view(w.editor, prizeWeek).Settled {
		t.Fatal("settled before anyone asked")
	}
	var last lastWeekView
	w.must(200, "GET", "/v1/prizes/last-week", c.tok["fikir"], nil, &last)
	if !last.Settled || last.WeekStart != prizeWeek || len(last.Winners) != 3 || last.Me != nil {
		t.Fatalf("last week for a non-winner: %+v", last)
	}
	if last.Winners[0].Name != "ayele" || last.Winners[0].Amount != 3000 || last.Winners[0].Score != 1500 ||
		last.Winners[2].Name != "dawit" || last.Winners[2].Amount != 750 {
		t.Fatalf("winners: %+v", last.Winners)
	}
	// The system settled it, so there is no actor.
	v := w.view(w.editor, prizeWeek)
	if !v.Settled || v.SettledBy != nil || v.Events[0].Action != "settled" || v.Events[0].ActorID != nil {
		t.Fatalf("a lazy settle is the system's: %+v", v)
	}

	// A winner sees their own prize, and the public list carries no payout details.
	w.must(200, "GET", "/v1/prizes/last-week", c.tok["eshete"], nil, &last)
	if last.Me == nil || last.Me.Place != 2 || last.Me.Amount != 1500 || last.Me.Status != "awarded" || !last.Winners[1].Me || last.Winners[0].Me {
		t.Fatalf("a winner's view: %+v", last)
	}
	var raw map[string]any
	w.must(200, "GET", "/v1/prizes/last-week", c.tok["fikir"], nil, &raw)
	for _, x := range raw["winners"].([]any) {
		for k := range x.(map[string]any) {
			if k == "claimPhone" || k == "userId" {
				t.Fatalf("the public winners list leaks %q", k)
			}
		}
	}

	var mine struct {
		Prizes []myPrize `json:"prizes"`
	}
	w.must(200, "GET", "/v1/prizes/mine", c.tok["ayele"], nil, &mine)
	if len(mine.Prizes) != 1 || mine.Prizes[0].Place != 1 {
		t.Fatalf("mine: %+v", mine)
	}
	w.must(200, "GET", "/v1/prizes/mine", c.tok["fikir"], nil, &mine)
	if len(mine.Prizes) != 0 {
		t.Fatalf("a non-winner has no prizes: %+v", mine)
	}
}

func TestPrizeConcurrentFirstReadsSettleOnce(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()
	var wg sync.WaitGroup
	codes := make([]int, 8)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = w.call("GET", "/v1/prizes/last-week", c.tok["fikir"], nil, nil)
		}()
	}
	wg.Wait()
	for _, code := range codes {
		if code != http.StatusOK {
			t.Fatalf("status codes: %v", codes)
		}
	}
	v := w.view(w.editor, prizeWeek)
	var rows int
	_ = w.pool.QueryRow(context.Background(), `SELECT count(*) FROM weekly_prizes`).Scan(&rows)
	if rows != 3 || countEvents(v, "settled") != 1 {
		t.Fatalf("settled more than once: %d prizes, events %+v", rows, v.Events)
	}
}

func TestPrizeCurrentWeekEligibility(t *testing.T) {
	w := newPrizeWorld(t) // the clock reads Thursday 2026-11-26: this week is 23 - 29 Nov
	// Last week's play goes in first: the first read after a week ends settles it, so winners
	// seeded after that read would be too late.
	c := w.seedWeek()
	tok, id := w.player("newbie", false)

	var cur currentView
	w.must(200, "GET", "/v1/prizes", tok, nil, &cur)
	if cur.WeekStart != "2026-11-23" || cur.WeekEnd != "2026-11-29" || cur.MinDays != 3 || cur.Eligibility.Eligible ||
		cur.Eligibility.Adult || cur.Eligibility.EnoughDays || !cur.Eligibility.SignedUp || cur.Eligibility.DaysPlayed != 0 ||
		len(cur.Amounts) != 3 || cur.Amounts[0] != 3000 || cur.Sponsor != nil || len(cur.Claimable) != 0 {
		t.Fatalf("a new player: %+v", cur)
	}

	w.days(id, "2026-11-23", 2, 400, 9_000)
	w.exec(`UPDATE users SET adult = true WHERE id = $1`, id)
	w.must(200, "GET", "/v1/prizes", tok, nil, &cur)
	if cur.Eligibility.Eligible || cur.Eligibility.EnoughDays || cur.Eligibility.DaysPlayed != 2 || !cur.Eligibility.Adult {
		t.Fatalf("two days isn't enough: %+v", cur.Eligibility)
	}
	w.finish(id, "2026-11-25", 400, 9_000)
	w.must(200, "GET", "/v1/prizes", tok, nil, &cur)
	if !cur.Eligibility.Eligible || !cur.Eligibility.EnoughDays || cur.Eligibility.DaysPlayed != 3 {
		t.Fatalf("three days is: %+v", cur.Eligibility)
	}

	// Declaring adult through the profile, the way the app does, counts.
	tok2, _ := w.player("later", false)
	w.must(200, "PATCH", "/v1/me", tok2, map[string]any{"adult": true}, nil)
	w.must(200, "GET", "/v1/prizes", tok2, nil, &cur)
	if !cur.Eligibility.Adult {
		t.Fatalf("PATCH /v1/me adult: %+v", cur.Eligibility)
	}

	// A winner's unclaimed prize is listed as claimable.
	w.must(200, "GET", "/v1/prizes", c.tok["ayele"], nil, &cur)
	if len(cur.Claimable) != 1 || cur.Claimable[0].Place != 1 || cur.Claimable[0].Status != "awarded" {
		t.Fatalf("claimable: %+v", cur.Claimable)
	}
	w.must(401, "GET", "/v1/prizes", "", nil, nil)
}

func TestPrizeClaimAndPayout(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()
	v := w.settle(prizeWeek)
	first, second := winnerOf(v, "ayele"), winnerOf(v, "eshete")
	claim := func(tok string, id int64) string { return fmt.Sprintf("/v1/prizes/%d/claim", id) }

	// Only a valid Ethiopian mobile number, and only the winner.
	w.must(400, "POST", claim("", first.ID), c.tok["ayele"], map[string]string{"phone": "12345"}, nil)
	w.must(400, "POST", claim("", first.ID), c.tok["ayele"], map[string]string{"phone": ""}, nil)
	w.must(404, "POST", claim("", first.ID), c.tok["eshete"], map[string]string{"phone": "0911234567"}, nil) // not theirs
	w.must(404, "POST", "/v1/prizes/99999/claim", c.tok["ayele"], map[string]string{"phone": "0911234567"}, nil)
	w.must(401, "POST", claim("", first.ID), "", map[string]string{"phone": "0911234567"}, nil)
	w.must(400, "POST", claim("", first.ID), c.tok["ayele"], map[string]any{"phone": "0911234567", "extra": 1}, nil)

	var got myPrize
	w.must(200, "POST", claim("", first.ID), c.tok["ayele"], map[string]string{"phone": "0911 23 45 67"}, &got)
	if got.Status != "claimed" || got.ClaimPhone == nil || *got.ClaimPhone != "+251911234567" || got.Amount != 3000 {
		t.Fatalf("claimed: %+v", got)
	}

	// Staff: editors see that it was claimed but not the number; admins see the number.
	ev, ad := w.view(w.editor, prizeWeek), w.view(w.admin, prizeWeek)
	if p := winnerOf(ev, "ayele"); p.Status != "claimed" || !p.Claimed || p.ClaimPhone != nil {
		t.Fatalf("the editor sees the payout number: %+v", p)
	}
	if p := winnerOf(ad, "ayele"); p.ClaimPhone == nil || *p.ClaimPhone != "+251911234567" {
		t.Fatalf("the admin should see the number: %+v", p)
	}
	for _, e := range ev.Events {
		if e.Action == "claimed" && (e.ActorID == nil || *e.ActorID != c.id["ayele"]) {
			t.Fatalf("claim event: %+v", e)
		}
	}

	// The number can be corrected until the prize is paid; the same number again changes nothing.
	w.must(200, "POST", claim("", first.ID), c.tok["ayele"], map[string]string{"phone": "0911234567"}, nil)
	if n := countEvents(w.view(w.admin, prizeWeek), "claim_updated"); n != 0 {
		t.Fatalf("the same number logged %d updates", n)
	}
	w.must(200, "POST", claim("", first.ID), c.tok["ayele"], map[string]string{"phone": "+251 70 111 2222"}, &got)
	if *got.ClaimPhone != "+251701112222" || countEvents(w.view(w.admin, prizeWeek), "claim_updated") != 1 {
		t.Fatalf("an update: %+v", got)
	}

	// Paying: admins only, and only a claimed prize.
	paid := func(id int64) string { return fmt.Sprintf("/v1/admin/prizes/%d/paid", id) }
	w.must(401, "POST", paid(first.ID), "", nil, nil)
	w.must(403, "POST", paid(first.ID), c.tok["ayele"], nil, nil)
	w.must(403, "POST", paid(first.ID), w.editor, map[string]string{"note": "x"}, nil)
	w.must(409, "POST", paid(second.ID), w.admin, nil, nil) // eshete hasn't given a number
	w.must(404, "POST", "/v1/admin/prizes/99999/paid", w.admin, nil, nil)
	w.must(400, "POST", paid(first.ID), w.admin, map[string]string{"note": string(make([]rune, 501))}, nil)

	var pr prizeRow
	w.must(200, "POST", paid(first.ID), w.admin, map[string]string{"note": "  Telebirr ref 8H2K9  "}, &pr)
	if pr.Status != "paid" || pr.PaidBy == nil || *pr.PaidBy != w.adminID || pr.PaidByName == nil || *pr.PaidByName != "admin" ||
		pr.PaidNote != "Telebirr ref 8H2K9" {
		t.Fatalf("paid: %+v", pr)
	}
	// Paying twice is refused, and a paid prize can't be claimed again or re-settled.
	w.must(409, "POST", paid(first.ID), w.admin, nil, nil)
	w.must(409, "POST", claim("", first.ID), c.tok["ayele"], map[string]string{"phone": "0922222222"}, nil)
	w.must(409, "POST", weekAdmin+prizeWeek+"/resettle", w.admin, nil, nil)

	// Everything that happened is on the record, with who did it.
	final := w.view(w.admin, prizeWeek)
	wantActions := []string{"settled", "claimed", "claim_updated", "paid"}
	if len(final.Events) != len(wantActions) {
		t.Fatalf("events: %+v", final.Events)
	}
	for i, a := range wantActions {
		if final.Events[i].Action != a {
			t.Fatalf("event %d: %+v", i, final.Events)
		}
	}
	last := final.Events[3]
	if last.ActorID == nil || *last.ActorID != w.adminID || last.Note != "Telebirr ref 8H2K9" || last.ActorName == nil || *last.ActorName != "admin" {
		t.Fatalf("paid event: %+v", last)
	}
	var mine struct {
		Prizes []myPrize `json:"prizes"`
	}
	w.must(200, "GET", "/v1/prizes/mine", c.tok["ayele"], nil, &mine)
	if mine.Prizes[0].Status != "paid" {
		t.Fatalf("the winner sees it paid: %+v", mine)
	}
	// Once paid, it no longer shows up as waiting for a number.
	var cur currentView
	w.must(200, "GET", "/v1/prizes", c.tok["ayele"], nil, &cur)
	if len(cur.Claimable) != 0 {
		t.Fatalf("claimable: %+v", cur.Claimable)
	}
}

func TestPrizeConcurrentPaymentsPayOnce(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()
	v := w.settle(prizeWeek)
	first := winnerOf(v, "ayele")
	w.must(200, "POST", fmt.Sprintf("/v1/prizes/%d/claim", first.ID), c.tok["ayele"], map[string]string{"phone": "0911234567"}, nil)

	var wg sync.WaitGroup
	codes := make([]int, 6)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = w.call("POST", fmt.Sprintf("/v1/admin/prizes/%d/paid", first.ID), w.admin, nil, nil)
		}()
	}
	wg.Wait()
	ok, conflict := 0, 0
	for _, code := range codes {
		switch code {
		case 200:
			ok++
		case 409:
			conflict++
		}
	}
	if ok != 1 || conflict != len(codes)-1 || countEvents(w.view(w.admin, prizeWeek), "paid") != 1 {
		t.Fatalf("codes %v", codes)
	}
}

func TestPrizeResettleBeforePayout(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()

	w.must(409, "POST", weekAdmin+prizeWeek+"/resettle", w.admin, nil, nil) // not settled yet

	v := w.settle(prizeWeek)
	ayele, dawit := winnerOf(v, "ayele"), winnerOf(v, "dawit")
	w.must(200, "POST", fmt.Sprintf("/v1/prizes/%d/claim", ayele.ID), c.tok["ayele"], map[string]string{"phone": "0911234567"}, nil)

	// Nothing changed since settling, so a re-settle keeps every winner, row and claim.
	same := func() weekView {
		var out weekView
		w.must(200, "POST", weekAdmin+prizeWeek+"/resettle", w.admin, nil, &out)
		return out
	}
	r := same()
	if len(r.Winners) != 3 || winnerOf(r, "ayele").ID != ayele.ID || winnerOf(r, "ayele").Status != "claimed" || winnerOf(r, "dawit").ID != dawit.ID {
		t.Fatalf("unchanged resettle: %+v", r.Winners)
	}

	// Bekele (3rd, but not an adult) now declares they are one. The standings put them above ayele, so
	// they win first prize, ayele drops to second keeping their claim, and dawit falls out of the top three.
	w.must(200, "PATCH", "/v1/me", c.tok["bekele"], map[string]any{"adult": true}, nil)
	w.must(403, "POST", weekAdmin+prizeWeek+"/resettle", w.editor, nil, nil)
	r = same()
	if len(r.Winners) != 3 || r.Winners[0].Name != "bekele" || r.Winners[0].Status != "awarded" ||
		r.Winners[1].Name != "ayele" || r.Winners[1].Place != 2 || r.Winners[1].Status != "claimed" ||
		r.Winners[1].Amount != 1500 || r.Winners[2].Name != "eshete" || r.Winners[2].Amount != 750 {
		t.Fatalf("after resettle: %+v", r.Winners)
	}
	if p := winnerOf(r, "ayele"); p.ClaimPhone == nil || *p.ClaimPhone != "+251911234567" || p.Amount != 1500 {
		t.Fatalf("ayele kept their number but takes the new place's amount: %+v", p)
	}
	if winnerOf(r, "dawit").Name != "" {
		t.Fatalf("dawit should be out: %+v", r.Winners)
	}
	for _, s := range r.Skipped {
		if s.Name == "bekele" {
			t.Fatalf("bekele is eligible now: %+v", r.Skipped)
		}
	}
	if countEvents(r, "resettled") != 2 {
		t.Fatalf("events: %+v", r.Events)
	}
	var rows int
	_ = w.pool.QueryRow(context.Background(), `SELECT count(*) FROM weekly_prizes`).Scan(&rows)
	if rows != 3 {
		t.Fatalf("%d prize rows", rows)
	}

	// Once any prize is paid, the week is frozen.
	w.must(200, "POST", fmt.Sprintf("/v1/admin/prizes/%d/paid", winnerOf(r, "ayele").ID), w.admin, nil, nil)
	w.must(409, "POST", weekAdmin+prizeWeek+"/resettle", w.admin, nil, nil)
}

func TestSponsorsCRUD(t *testing.T) {
	w := newPrizeWorld(t)
	tok, _ := w.player("player", true)

	var empty struct {
		Sponsors []sponsorRow `json:"sponsors"`
	}
	w.must(200, "GET", "/v1/admin/sponsors", w.editor, nil, &empty)
	if empty.Sponsors == nil || len(empty.Sponsors) != 0 {
		t.Fatalf("no sponsors yet: %+v", empty)
	}

	w.must(401, "GET", "/v1/admin/sponsors", "", nil, nil)
	w.must(403, "GET", "/v1/admin/sponsors", tok, nil, nil)
	w.must(403, "POST", "/v1/admin/sponsors", tok, map[string]any{"name": "x"}, nil)

	for name, body := range map[string]map[string]any{
		"no name":      {"name": "  "},
		"bad colour":   {"name": "x", "color": "red"},
		"bad link":     {"name": "x", "linkUrl": "javascript:alert(1)"},
		"bad phone":    {"name": "x", "phones": []string{"123"}},
		"long tagline": {"name": "x", "tagline": map[string]string{"en": string(make([]rune, 200)), "am": ""}},
		"unknown":      {"name": "x", "bogus": true},
	} {
		code := w.call("POST", "/v1/admin/sponsors", w.editor, body, nil)
		if code != 400 {
			t.Fatalf("%s: status %d", name, code)
		}
	}

	var ps sponsorRow
	w.must(201, "POST", "/v1/admin/sponsors", w.editor, map[string]any{
		"name": "The PS Market", "color": "#b5386a", "logoUrl": "https://psmarket.et/logo.png",
		"tagline": map[string]string{"en": "Buy. Sell. Games.", "am": "ይግዙ። ይሽጡ።"},
		"phones":  []string{"0941709229", "0950029922"},
	}, &ps)
	if ps.ID == 0 || ps.Name != "The PS Market" || ps.Color != "#B5386A" || !ps.Active || len(ps.Phones) != 2 || ps.Phones[0] != "+251941709229" ||
		ps.Tagline.Am != "ይግዙ። ይሽጡ።" || ps.LogoURL != "https://psmarket.et/logo.png" {
		t.Fatalf("created: %+v", ps)
	}

	var patched sponsorRow
	w.must(200, "PATCH", fmt.Sprintf("/v1/admin/sponsors/%d", ps.ID), w.editor, map[string]any{"name": "PS Market", "active": false}, &patched)
	if patched.Name != "PS Market" || patched.Active || patched.Color != "#B5386A" || len(patched.Phones) != 2 {
		t.Fatalf("a patch leaves the other fields alone: %+v", patched)
	}
	w.must(200, "PATCH", fmt.Sprintf("/v1/admin/sponsors/%d", ps.ID), w.editor, map[string]any{"phones": []string{}, "active": true}, &patched)
	if len(patched.Phones) != 0 || !patched.Active {
		t.Fatalf("clearing phones: %+v", patched)
	}
	w.must(400, "PATCH", fmt.Sprintf("/v1/admin/sponsors/%d", ps.ID), w.editor, map[string]any{"color": "nope"}, nil)
	w.must(404, "PATCH", "/v1/admin/sponsors/9999", w.editor, map[string]any{"name": "x"}, nil)
	w.must(404, "PATCH", "/v1/admin/sponsors/abc", w.editor, map[string]any{"name": "x"}, nil)
	w.must(403, "PATCH", fmt.Sprintf("/v1/admin/sponsors/%d", ps.ID), tok, map[string]any{"name": "x"}, nil)

	var list struct {
		Sponsors []sponsorRow `json:"sponsors"`
	}
	w.must(200, "GET", "/v1/admin/sponsors", w.editor, nil, &list)
	if len(list.Sponsors) != 1 || list.Sponsors[0].Name != "PS Market" {
		t.Fatalf("list: %+v", list)
	}
}

func TestPrizeSponsorRotationAssignmentAndFreezing(t *testing.T) {
	w := newPrizeWorld(t)
	mk := func(name string) sponsorRow {
		var s sponsorRow
		w.must(201, "POST", "/v1/admin/sponsors", w.editor, map[string]any{"name": name}, &s)
		return s
	}
	s1, s2 := mk("One"), mk("Two")
	_, a := w.player("ayele", true)
	w.days(a, prizeWeek, 3, 500, 9_000)
	w.days(a, "2026-11-09", 3, 500, 9_000)

	// With no sponsors a week still settles, just without one; a single sponsor funds every week.
	if v := w.view(w.editor, "2026-11-02"); v.Sponsor == nil || v.Sponsor.ID != s1.ID && v.Sponsor.ID != s2.ID {
		t.Fatalf("the preview shows the rotation's pick: %+v", v.Sponsor)
	}

	// Two sponsors take turns: consecutive weeks get different ones, and the pick repeats every two weeks.
	var cur, nxt weekView
	w.must(200, "GET", weekAdmin+"2026-11-09", w.editor, nil, &cur)
	w.must(200, "GET", weekAdmin+prizeWeek, w.editor, nil, &nxt)
	if cur.Sponsor == nil || nxt.Sponsor == nil || cur.Sponsor.ID == nxt.Sponsor.ID {
		t.Fatalf("consecutive weeks rotate: %+v / %+v", cur.Sponsor, nxt.Sponsor)
	}
	var two weekView
	w.must(200, "GET", weekAdmin+"2026-11-02", w.editor, nil, &two)
	if two.Sponsor.ID != nxt.Sponsor.ID {
		t.Fatalf("every second week repeats: %+v", two.Sponsor)
	}

	// Assigning by hand beats rotation, and so do custom amounts. Editors can't; inactive sponsors aren't allowed.
	other := s1.ID
	if nxt.Sponsor.ID == s1.ID {
		other = s2.ID
	}
	put := func(tok string, code int, week string, body any) weekView {
		var v weekView
		w.must(code, "PUT", weekAdmin+week, tok, body, &v)
		return v
	}
	put(w.editor, 403, prizeWeek, map[string]any{"sponsorId": other})
	put(w.admin, 400, prizeWeek, map[string]any{"sponsorId": 9999})
	put(w.admin, 400, prizeWeek, map[string]any{"amounts": []int{5, 5}})
	put(w.admin, 400, prizeWeek, map[string]any{"amounts": []int{5, 0, 1}})
	assigned := put(w.admin, 200, prizeWeek, map[string]any{"sponsorId": other, "amounts": []int{100, 50, 25}})
	if !assigned.Assigned || assigned.Sponsor.ID != other || fmt.Sprint(assigned.Amounts) != "[100 50 25]" || countEvents(assigned, "assigned") != 1 {
		t.Fatalf("assigned: %+v", assigned)
	}
	// Putting an empty body hands the week back to rotation and the default amounts.
	back := put(w.admin, 200, prizeWeek, nil)
	if back.Sponsor.ID != nxt.Sponsor.ID || fmt.Sprint(back.Amounts) != "[3000 1500 750]" {
		t.Fatalf("back to rotation: %+v", back)
	}
	put(w.admin, 200, prizeWeek, map[string]any{"sponsorId": other, "amounts": []int{100, 50, 25}})

	// The sponsor and amounts are frozen onto the week when it settles.
	v := w.settle(prizeWeek)
	if v.Sponsor.ID != other || v.Winners[0].Amount != 100 || v.Winners[0].SponsorID == nil || *v.Winners[0].SponsorID != other {
		t.Fatalf("settled with the assigned sponsor and amounts: %+v", v)
	}
	// ...so later changes don't rewrite history: deactivating the sponsor, or assigning the week again.
	w.must(200, "PATCH", fmt.Sprintf("/v1/admin/sponsors/%d", other), w.editor, map[string]any{"active": false, "name": "Renamed"}, nil)
	w.must(409, "PUT", weekAdmin+prizeWeek, w.admin, map[string]any{"sponsorId": nxt.Sponsor.ID}, nil)
	after := w.view(w.editor, prizeWeek)
	if after.Sponsor.ID != other || after.Winners[0].Amount != 100 {
		t.Fatalf("frozen: %+v", after)
	}
	w.must(400, "PUT", weekAdmin+"2026-11-09", w.admin, map[string]any{"sponsorId": other}, nil) // inactive now

	// Players see the sponsor with the winners, and a future week can be lined up ahead.
	var last lastWeekView
	w.must(200, "GET", "/v1/prizes/last-week", w.admin, nil, &last)
	if last.Sponsor == nil || last.Sponsor.ID != other || last.Amounts[0] != 100 {
		t.Fatalf("last week: %+v", last)
	}
	put(w.admin, 200, "2026-12-07", map[string]any{"sponsorId": nxt.Sponsor.ID})
	w.must(400, "PUT", weekAdmin+"2099-01-05", w.admin, map[string]any{}, nil) // absurdly far ahead
}

func TestPrizeWeeksList(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()
	w.must(401, "GET", "/v1/admin/prizes/weeks", "", nil, nil)
	w.must(403, "GET", "/v1/admin/prizes/weeks", c.tok["ayele"], nil, nil)

	list := func() []weekSummary {
		var out struct {
			Weeks []weekSummary `json:"weeks"`
		}
		w.must(200, "GET", "/v1/admin/prizes/weeks", w.editor, nil, &out)
		return out.Weeks
	}
	// Four finished weeks since launch (the first starts Monday 26 Oct), none settled.
	weeks := list()
	if len(weeks) != 4 || weeks[0].WeekStart != "2026-11-16" || weeks[3].WeekStart != "2026-10-26" {
		t.Fatalf("weeks: %+v", weeks)
	}
	for _, x := range weeks {
		if x.Settled || !x.Final {
			t.Fatalf("unsettled finished weeks: %+v", x)
		}
	}
	v := w.settle(prizeWeek)
	w.must(200, "POST", fmt.Sprintf("/v1/prizes/%d/claim", v.Winners[0].ID), c.tok["ayele"], map[string]string{"phone": "0911234567"}, nil)
	w.must(200, "POST", fmt.Sprintf("/v1/admin/prizes/%d/paid", v.Winners[0].ID), w.admin, nil, nil)
	w.must(200, "POST", fmt.Sprintf("/v1/prizes/%d/claim", v.Winners[1].ID), c.tok["eshete"], map[string]string{"phone": "0911234568"}, nil)

	weeks = list()
	if len(weeks) != 4 {
		t.Fatalf("weeks: %+v", weeks)
	}
	top := weeks[0]
	if !top.Settled || top.Winners != 3 || top.Claimed != 2 || top.Paid != 1 || top.TotalAmount != 5250 {
		t.Fatalf("the settled week: %+v", top)
	}
	if weeks[1].Settled {
		t.Fatalf("the others are still unsettled: %+v", weeks[1])
	}
	// Lining up a coming week adds it to the list.
	w.must(200, "PUT", weekAdmin+"2026-11-30", w.admin, map[string]any{}, nil)
	if got := list(); len(got) != 5 || got[0].WeekStart != "2026-11-30" || got[0].Final {
		t.Fatalf("weeks: %+v", got)
	}
	w.must(400, "GET", weekAdmin+"2026-10-19", w.editor, nil, nil)
	w.must(403, "POST", weekAdmin+prizeWeek+"/settle", w.editor, nil, nil)
	w.must(403, "POST", weekAdmin+prizeWeek+"/settle", c.tok["ayele"], nil, nil)
	w.must(401, "POST", weekAdmin+prizeWeek+"/settle", "", nil, nil)
}

func TestWeeklyBoardPrizeEligibleBadge(t *testing.T) {
	w := newPrizeWorld(t)
	c := w.seedWeek()
	type line struct {
		Name          string `json:"name"`
		PrizeEligible *bool  `json:"prizeEligible"`
	}
	var board struct {
		Top []line `json:"top"`
		Me  *line  `json:"me"`
	}

	// Staff see the badge on every line.
	w.must(200, "GET", "/v1/weekly/leaderboard?week="+prizeWeek, w.editor, nil, &board)
	want := map[string]bool{"chala": false, "girma": false, "bekele": false, "ayele": true, "eshete": true, "dawit": true, "fikir": true}
	if len(board.Top) != len(want) {
		t.Fatalf("top: %+v", board.Top)
	}
	for _, l := range board.Top {
		if l.PrizeEligible == nil || *l.PrizeEligible != want[l.Name] {
			t.Fatalf("%s: prizeEligible %v, want %v", l.Name, l.PrizeEligible, want[l.Name])
		}
	}

	// Players see only their own: others' age declarations aren't theirs to read.
	board.Top, board.Me = nil, nil
	w.must(200, "GET", "/v1/weekly/leaderboard?week="+prizeWeek, c.tok["bekele"], nil, &board)
	for _, l := range board.Top {
		if l.Name != "bekele" && l.PrizeEligible != nil {
			t.Fatalf("a player can see %s's eligibility", l.Name)
		}
		if l.Name == "bekele" && (l.PrizeEligible == nil || *l.PrizeEligible) {
			t.Fatalf("bekele's own line: %+v", l)
		}
	}
	if board.Me == nil || board.Me.PrizeEligible == nil || *board.Me.PrizeEligible {
		t.Fatalf("bekele's me line: %+v", board.Me)
	}
	board.Top, board.Me = nil, nil
	w.must(200, "GET", "/v1/weekly/leaderboard?week="+prizeWeek, c.tok["ayele"], nil, &board)
	if board.Me == nil || board.Me.PrizeEligible == nil || !*board.Me.PrizeEligible {
		t.Fatalf("ayele's me line: %+v", board.Me)
	}
}
