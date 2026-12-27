package server

import (
	"context"
	"fmt"
	"net/http"
	"testing"
)

// --- helpers ---------------------------------------------------------------------------------

type sFriends struct {
	Code    string `json:"code"`
	Friends []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"friends"`
}

type sLeague struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Invite      string `json:"invite"`
	Owner       bool   `json:"owner"`
	MemberCount int    `json:"memberCount"`
	JoinedAt    int64  `json:"joinedAt"`
}

type sDetail struct {
	League  sLeague `json:"league"`
	Members []struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		You   bool   `json:"you"`
		Owner bool   `json:"owner"`
	} `json:"members"`
}

type sBoard struct {
	Entries []struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		Score      int    `json:"score"`
		DaysPlayed int    `json:"daysPlayed"`
		Rank       int    `json:"rank"`
		Me         bool   `json:"me"`
	} `json:"entries"`
}

type sAdminLeague struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	OwnerID     int64   `json:"ownerId"`
	OwnerName   *string `json:"ownerName"`
	MemberCount int     `json:"memberCount"`
	Status      string  `json:"status"`
	ClosedAt    *string `json:"closedAt"`
}

type sAdminDetail struct {
	League  sAdminLeague `json:"league"`
	Members []struct {
		UserID int64   `json:"userId"`
		Name   *string `json:"name"`
		Role   string  `json:"role"`
	} `json:"members"`
}

func (u *refUser) friends() sFriends {
	var f sFriends
	u.e.must(200, "GET", "/v1/friends", u.tok(), nil, &f)
	return f
}

func (u *refUser) addFriend(want int, code string) string {
	u.e.t.Helper()
	var out apiErr
	u.e.must(want, "POST", "/v1/friends", u.tok(), map[string]string{"code": code}, &out)
	return out.Error.Code
}

func (u *refUser) makeLeague(name string) sLeague {
	u.e.t.Helper()
	var l sLeague
	u.e.must(201, "POST", "/v1/leagues", u.tok(), map[string]string{"name": name}, &l)
	return l
}

func (u *refUser) join(want int, invite string) (code string, res struct {
	OK      bool    `json:"ok"`
	League  sLeague `json:"league"`
	Already bool    `json:"already"`
}) {
	u.e.t.Helper()
	var raw struct {
		apiErr
		OK      bool    `json:"ok"`
		League  sLeague `json:"league"`
		Already bool    `json:"already"`
	}
	u.e.must(want, "POST", "/v1/leagues/join", u.tok(), map[string]string{"invite": invite}, &raw)
	res.OK, res.League, res.Already = raw.OK, raw.League, raw.Already
	return raw.Error.Code, res
}

func (u *refUser) detail(want int, id string) sDetail {
	u.e.t.Helper()
	var d sDetail
	u.e.must(want, "GET", "/v1/leagues/"+id, u.tok(), nil, &d)
	return d
}

func (u *refUser) leagues() []sLeague {
	var out struct {
		Leagues []sLeague `json:"leagues"`
	}
	u.e.must(200, "GET", "/v1/leagues", u.tok(), nil, &out)
	return out.Leagues
}

func (u *refUser) board(id, period string) sBoard {
	u.e.t.Helper()
	var b sBoard
	u.e.must(200, "GET", fmt.Sprintf("/v1/leagues/%s/leaderboard?period=%s", id, period), u.tok(), nil, &b)
	return b
}

// dummyUser makes a player without logging in, for filling lists.
func (e *env) dummyUser(name string) int64 {
	e.t.Helper()
	var id int64
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO users (display_name) VALUES ($1) RETURNING id`, name).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

// score records a finished Daily Challenge on a day with a score.
func (e *env) score(userID int64, day string, score int, flagged bool) {
	e.exec(`INSERT INTO daily_attempts (user_id, day, finished_at, score, correct, total_ms, flagged)
		VALUES ($1, $2::text::date, now(), $3, $3 / 100, 30000, $4)`, userID, day, score, flagged)
}

// --- friends ---------------------------------------------------------------------------------

func TestSocialAuthRequired(t *testing.T) {
	e := newEnv(t)
	for _, r := range [][2]string{
		{"GET", "/v1/friends"}, {"POST", "/v1/friends"}, {"DELETE", "/v1/friends/abc"},
		{"GET", "/v1/leagues"}, {"POST", "/v1/leagues"}, {"POST", "/v1/leagues/join"}, {"GET", "/v1/leagues/1"},
		{"POST", "/v1/leagues/1/leave"}, {"DELETE", "/v1/leagues/1/members/abc"}, {"GET", "/v1/leagues/1/leaderboard"},
		{"GET", "/v1/admin/leagues"}, {"GET", "/v1/admin/leagues/1"},
		{"POST", "/v1/admin/leagues/1/members/2/remove"}, {"POST", "/v1/admin/leagues/1/close"},
	} {
		e.must(401, r[0], r[1], "", nil, nil)
	}
	p := e.refUser(1, "Player")
	for _, r := range [][2]string{{"GET", "/v1/admin/leagues"}, {"GET", "/v1/admin/leagues/1"}} {
		e.must(403, r[0], r[1], p.tok(), nil, nil)
	}
}

func TestFriendsAreMutual(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	if f := a.friends(); f.Code != a.code() || len(f.Friends) != 0 || f.Friends == nil {
		t.Fatalf("empty list: %+v", f)
	}
	a.addFriend(201, b.code())

	fa, fb := a.friends(), b.friends()
	if len(fa.Friends) != 1 || fa.Friends[0].ID != b.code() || fa.Friends[0].Name != "Dawit" {
		t.Fatalf("a's friends: %+v", fa)
	}
	if len(fb.Friends) != 1 || fb.Friends[0].ID != a.code() || fb.Friends[0].Name != "Hana" {
		t.Fatalf("b should see a too: %+v", fb)
	}

	e.must(204, "DELETE", "/v1/friends/"+b.code(), a.tok(), nil, nil)
	if len(a.friends().Friends) != 0 || len(b.friends().Friends) != 0 {
		t.Fatal("removing must work both ways")
	}
	e.must(204, "DELETE", "/v1/friends/"+b.code(), a.tok(), nil, nil) // not friends any more: still fine
	e.must(204, "DELETE", "/v1/friends/zzzzzzzz", a.tok(), nil, nil)  // nobody's code
}

func TestFriendsRefusals(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	for code, want := range map[string]struct {
		status int
		code   string
	}{
		"!!":       {400, "bad_code"},
		"":         {400, "bad_code"},
		a.code():   {409, "self"},
		"zzzzzzzz": {404, "unknown_code"},
	} {
		if got := a.addFriend(want.status, code); got != want.code {
			t.Fatalf("code %q: got %q, want %q", code, got, want.code)
		}
	}
	a.addFriend(201, b.code())
	if got := a.addFriend(409, b.code()); got != "already" {
		t.Fatalf("duplicate: %q", got)
	}
	if got := b.addFriend(409, a.code()); got != "already" {
		t.Fatalf("the other direction is the same friendship: %q", got)
	}
}

func TestFriendsListIsCappedForBothPlayers(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	for i := range 49 {
		other := e.dummyUser(fmt.Sprintf("Friend %d", i))
		e.exec(`INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2), ($2, $1)`, a.User.ID, other)
	}
	a.addFriend(201, b.code()) // the 50th
	if got := a.addFriend(409, c.code()); got != "full" {
		t.Fatalf("51st friend: %q", got)
	}
	if got := c.addFriend(409, a.code()); got != "full" {
		t.Fatalf("adding someone whose list is full: %q", got)
	}
	if len(c.friends().Friends) != 0 {
		t.Fatal("a refused friendship left a row")
	}
}

func TestFriendsHidesBannedPlayers(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	a.addFriend(201, b.code())
	e.exec(`UPDATE users SET status = 'banned' WHERE id = $1`, b.User.ID)
	if len(a.friends().Friends) != 0 {
		t.Fatal("a banned player is still listed")
	}
}

// --- leagues ---------------------------------------------------------------------------------

func TestLeagueCreateListJoinAndDetail(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")

	for _, name := range []string{"", "x", " y ", "this name is much too long for it"} {
		var out apiErr
		e.must(400, "POST", "/v1/leagues", a.tok(), map[string]string{"name": name}, &out)
		if out.Error.Code != "league_invalid" {
			t.Fatalf("name %q: %q", name, out.Error.Code)
		}
	}
	l := a.makeLeague("  Office  ")
	if l.Name != "Office" || !l.Owner || l.MemberCount != 1 || len(l.Invite) != 8 || l.JoinedAt == 0 {
		t.Fatalf("created: %+v", l)
	}

	if code, res := b.join(200, l.Invite); code != "" || !res.OK || res.Already || res.League.Owner || res.League.MemberCount != 2 || res.League.ID != l.ID {
		t.Fatalf("join: %q %+v", code, res)
	}
	if _, res := b.join(200, l.Invite); !res.Already || res.League.MemberCount != 2 {
		t.Fatalf("joining twice: %+v", res)
	}
	if code, _ := c.join(400, "nope"); code != "bad_invite" {
		t.Fatalf("malformed invite: %q", code)
	}
	if code, _ := c.join(404, "zzzzzzzz"); code != "not_found" {
		t.Fatalf("unknown invite: %q", code)
	}

	if got := b.leagues(); len(got) != 1 || got[0].ID != l.ID || got[0].Owner || got[0].MemberCount != 2 {
		t.Fatalf("b's leagues: %+v", got)
	}
	if got := c.leagues(); got == nil || len(got) != 0 {
		t.Fatalf("c is in none, and must get []: %+v", got)
	}

	d := b.detail(200, l.ID)
	if len(d.Members) != 2 || !d.Members[0].Owner || d.Members[0].ID != a.code() || d.Members[0].Name != "Hana" || d.Members[0].You ||
		d.Members[1].ID != b.code() || !d.Members[1].You || d.Members[1].Owner {
		t.Fatalf("detail: %+v", d)
	}
	// Not a member, a made-up id and a malformed id all look the same.
	c.detail(404, l.ID)
	c.detail(404, "99999")
	c.detail(404, "abc")
}

func TestLeagueIsFull(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	l := a.makeLeague("Crowd")
	for i := range 49 {
		e.exec(`INSERT INTO league_members (league_id, user_id) VALUES ($1, $2)`, l.ID, e.dummyUser(fmt.Sprintf("M%d", i)))
	}
	if code, _ := b.join(409, l.Invite); code != "full" {
		t.Fatalf("joining a full league: %q", code)
	}
	// A member of a full league can still look it up and "join" again.
	if _, res := a.join(200, l.Invite); !res.Already {
		t.Fatal("an existing member must not be refused")
	}
}

func TestLeagueOwnerLimit(t *testing.T) {
	e := newEnv(t)
	a := e.refUser(1, "Hana")
	for i := range 10 {
		a.makeLeague(fmt.Sprintf("League %d", i))
	}
	var out apiErr
	e.must(409, "POST", "/v1/leagues", a.tok(), map[string]string{"name": "One more"}, &out)
	if out.Error.Code != "league_limit" {
		t.Fatalf("11th league: %q", out.Error.Code)
	}
}

func TestLeagueLeaveAndOwnership(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)
	e.advance(60_000_000_000) // c joins later than b
	c.join(200, l.Invite)

	e.must(204, "POST", "/v1/leagues/"+l.ID+"/leave", c.tok(), nil, nil)
	e.must(204, "POST", "/v1/leagues/"+l.ID+"/leave", c.tok(), nil, nil) // already out: nothing to do
	e.must(204, "POST", "/v1/leagues/999/leave", c.tok(), nil, nil)
	c.detail(404, l.ID)

	// The owner leaves: the longest-standing member takes over.
	e.must(204, "POST", "/v1/leagues/"+l.ID+"/leave", a.tok(), nil, nil)
	d := b.detail(200, l.ID)
	if len(d.Members) != 1 || !d.Members[0].Owner || !d.League.Owner {
		t.Fatalf("b should own it now: %+v", d)
	}
	// The last one out closes it.
	e.must(204, "POST", "/v1/leagues/"+l.ID+"/leave", b.tok(), nil, nil)
	if code, _ := c.join(410, l.Invite); code != "closed" {
		t.Fatalf("joining an emptied league: %q", code)
	}
}

func TestLeagueOwnerRemovesMembers(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)

	e.must(403, "DELETE", "/v1/leagues/"+l.ID+"/members/"+a.code(), b.tok(), nil, nil) // not the owner
	e.must(404, "DELETE", "/v1/leagues/"+l.ID+"/members/"+a.code(), c.tok(), nil, nil) // not even a member
	var out apiErr
	e.must(409, "DELETE", "/v1/leagues/"+l.ID+"/members/"+a.code(), a.tok(), nil, &out)
	if out.Error.Code != "cannot_remove_owner" {
		t.Fatalf("removing yourself: %q", out.Error.Code)
	}
	e.must(404, "DELETE", "/v1/leagues/"+l.ID+"/members/"+c.code(), a.tok(), nil, nil) // not in the league
	e.must(404, "DELETE", "/v1/leagues/"+l.ID+"/members/zzzzzzzz", a.tok(), nil, nil)
	e.must(204, "DELETE", "/v1/leagues/"+l.ID+"/members/"+b.code(), a.tok(), nil, nil)

	b.detail(404, l.ID)
	if len(b.leagues()) != 0 || a.detail(200, l.ID).League.MemberCount != 1 {
		t.Fatal("b should be out")
	}
	// A removed player can come back with the invite; removal isn't a ban.
	b.join(200, l.Invite)
}

func TestLeagueBannedMembersDropOut(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)
	e.exec(`UPDATE users SET status = 'banned' WHERE id = $1`, b.User.ID)
	if d := a.detail(200, l.ID); len(d.Members) != 1 || d.League.MemberCount != 1 {
		t.Fatalf("banned member still listed: %+v", d)
	}
}

// --- the board -------------------------------------------------------------------------------

func TestLeagueBoardRanksMembersOnly(t *testing.T) {
	e := newEnv(t)
	a, b, c, outsider := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara"), e.refUser(4, "Out")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)
	c.join(200, l.Invite)

	// Today is Thursday 2026-11-26; the week began Monday the 23rd.
	e.score(a.User.ID, "2026-11-26", 500, false)
	e.score(b.User.ID, "2026-11-26", 400, false)
	e.score(b.User.ID, "2026-11-25", 300, false)
	e.score(outsider.User.ID, "2026-11-26", 900, false) // not in the league
	e.score(c.User.ID, "2026-11-17", 800, false)        // last week only

	week := b.board(l.ID, "week")
	if len(week.Entries) != 2 || week.Entries[0].Name != "Dawit" || week.Entries[0].Score != 700 || week.Entries[0].DaysPlayed != 2 ||
		week.Entries[0].Rank != 1 || !week.Entries[0].Me || week.Entries[0].ID != b.code() ||
		week.Entries[1].Name != "Hana" || week.Entries[1].Score != 500 || week.Entries[1].Rank != 2 || week.Entries[1].Me {
		t.Fatalf("week: %+v", week.Entries)
	}
	today := a.board(l.ID, "today")
	if len(today.Entries) != 2 || today.Entries[0].Name != "Hana" || today.Entries[0].Score != 500 || !today.Entries[0].Me || today.Entries[1].Score != 400 || today.Entries[1].DaysPlayed != 1 {
		t.Fatalf("today: %+v", today.Entries)
	}
	last := c.board(l.ID, "lastWeek")
	if len(last.Entries) != 1 || last.Entries[0].Name != "Sara" || last.Entries[0].Score != 800 {
		t.Fatalf("lastWeek: %+v", last.Entries)
	}
	if got := a.board(l.ID, ""); len(got.Entries) != 2 { // the default period is the week
		t.Fatalf("default period: %+v", got.Entries)
	}

	// The same rules as the weekly board: the same player and the same numbers.
	var global struct {
		Top []struct {
			Name  string
			Score int
		}
	}
	e.must(200, "GET", "/v1/weekly/leaderboard", a.tok(), nil, &global)
	for _, g := range global.Top {
		for _, m := range week.Entries {
			if g.Name == m.Name && g.Score != m.Score {
				t.Fatalf("%s: league board says %d, weekly board says %d", g.Name, m.Score, g.Score)
			}
		}
	}
}

func TestLeagueBoardLeavesOutFlaggedAttemptsAndSharesRanks(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)
	c.join(200, l.Invite)
	e.score(a.User.ID, "2026-11-26", 500, false)
	e.score(b.User.ID, "2026-11-26", 500, false) // a dead heat with a: same score and time
	e.score(c.User.ID, "2026-11-26", 900, true)  // flagged as automated

	got := a.board(l.ID, "week")
	if len(got.Entries) != 2 || got.Entries[0].Rank != 1 || got.Entries[1].Rank != 1 {
		t.Fatalf("a tie shares a rank, and a flagged attempt doesn't count: %+v", got.Entries)
	}
}

func TestLeagueBoardAccessAndPeriod(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	l := a.makeLeague("Office")
	e.must(404, "GET", "/v1/leagues/"+l.ID+"/leaderboard", b.tok(), nil, nil) // not a member
	e.must(404, "GET", "/v1/leagues/abc/leaderboard", a.tok(), nil, nil)
	var out apiErr
	e.must(400, "GET", "/v1/leagues/"+l.ID+"/leaderboard?period=year", a.tok(), nil, &out)
	if out.Error.Code != "period_invalid" {
		t.Fatalf("bad period: %q", out.Error.Code)
	}
	if got := a.board(l.ID, "week"); got.Entries == nil || len(got.Entries) != 0 {
		t.Fatalf("an empty board must be []: %+v", got)
	}
}

func TestFriendsLeagueBoard(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	a.addFriend(201, b.code())
	e.score(a.User.ID, "2026-11-26", 300, false)
	e.score(b.User.ID, "2026-11-26", 400, false)
	e.score(c.User.ID, "2026-11-26", 900, false) // not a's friend

	got := a.board("friends", "week")
	if len(got.Entries) != 2 || got.Entries[0].Name != "Dawit" || got.Entries[1].Name != "Hana" || !got.Entries[1].Me {
		t.Fatalf("friends league: %+v", got.Entries)
	}
	if got := c.board("friends", "week"); len(got.Entries) != 1 || got.Entries[0].Name != "Sara" {
		t.Fatalf("someone with no friends sees only themselves: %+v", got.Entries)
	}
}

// --- staff -----------------------------------------------------------------------------------

func (e *env) adminLeagues(tok, query string) (out struct {
	Leagues []sAdminLeague `json:"leagues"`
	Total   int            `json:"total"`
}) {
	e.t.Helper()
	e.must(200, "GET", "/v1/admin/leagues"+query, tok, nil, &out)
	return out
}

func TestAdminLeagueListDetailAndFilters(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	office := a.makeLeague("Office")
	b.join(200, office.Invite)
	school := c.makeLeague("School friends")
	e.must(200, "POST", "/v1/admin/leagues/"+school.ID+"/close", admin.tok(), map[string]string{"note": "abusive name"}, nil)

	all := e.adminLeagues(ed.AccessToken, "") // an editor may read
	if all.Total != 2 || len(all.Leagues) != 2 || all.Leagues[0].Name != "School friends" || all.Leagues[1].MemberCount != 2 {
		t.Fatalf("list: %+v", all)
	}
	if got := e.adminLeagues(admin.tok(), "?status=open"); len(got.Leagues) != 1 || got.Leagues[0].Name != "Office" || got.Leagues[0].Status != "open" {
		t.Fatalf("open: %+v", got)
	}
	if got := e.adminLeagues(admin.tok(), "?status=closed"); len(got.Leagues) != 1 || got.Leagues[0].Status != "closed" || got.Leagues[0].ClosedAt == nil {
		t.Fatalf("closed: %+v", got)
	}
	if got := e.adminLeagues(admin.tok(), "?q=offi"); len(got.Leagues) != 1 || got.Leagues[0].Name != "Office" {
		t.Fatalf("league name: %+v", got)
	}
	if got := e.adminLeagues(admin.tok(), "?q=sara"); len(got.Leagues) != 1 || got.Leagues[0].Name != "School friends" || got.Leagues[0].OwnerName == nil {
		t.Fatalf("owner name: %+v", got)
	}
	if got := e.adminLeagues(admin.tok(), fmt.Sprintf("?q=%d", a.User.ID)); len(got.Leagues) != 1 || got.Leagues[0].OwnerID != a.User.ID {
		t.Fatalf("owner id: %+v", got)
	}
	if got := e.adminLeagues(admin.tok(), "?q=nothing"); got.Leagues == nil || len(got.Leagues) != 0 {
		t.Fatalf("empty must be []: %+v", got)
	}

	var d sAdminDetail
	e.must(200, "GET", "/v1/admin/leagues/"+office.ID, ed.AccessToken, nil, &d)
	if len(d.Members) != 2 || d.Members[0].Role != "owner" || d.Members[0].UserID != a.User.ID || d.Members[1].Role != "member" {
		t.Fatalf("detail: %+v", d)
	}
	for _, id := range []string{"999", "abc"} {
		var out apiErr
		e.must(404, "GET", "/v1/admin/leagues/"+id, ed.AccessToken, nil, &out)
		if out.Error.Code != "league_not_found" {
			t.Fatalf("missing league %q: %q", id, out.Error.Code)
		}
	}
}

func TestAdminLeagueRemoveMemberAndClose(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)
	rm := fmt.Sprintf("/v1/admin/leagues/%s/members/%d/remove", l.ID, b.User.ID)
	cl := "/v1/admin/leagues/" + l.ID + "/close"

	// Editors read only.
	e.must(403, "POST", rm, ed.AccessToken, map[string]string{"note": "x"}, nil)
	e.must(403, "POST", cl, ed.AccessToken, map[string]string{"note": "x"}, nil)
	// A note is required.
	var out apiErr
	e.must(400, "POST", rm, admin.tok(), map[string]string{"note": " "}, &out)
	if out.Error.Code != "note_invalid" {
		t.Fatalf("note: %q", out.Error.Code)
	}
	e.must(400, "POST", cl, admin.tok(), map[string]string{}, nil)

	// The owner can't be removed; someone who isn't in it can't either.
	e.must(409, "POST", fmt.Sprintf("/v1/admin/leagues/%s/members/%d/remove", l.ID, a.User.ID), admin.tok(), map[string]string{"note": "x"}, &out)
	if out.Error.Code != "owner_cannot_be_removed" {
		t.Fatalf("owner: %q", out.Error.Code)
	}
	e.must(409, "POST", fmt.Sprintf("/v1/admin/leagues/%s/members/%d/remove", l.ID, c.User.ID), admin.tok(), map[string]string{"note": "x"}, &out)
	if out.Error.Code != "not_a_member" {
		t.Fatalf("stranger: %q", out.Error.Code)
	}
	e.must(404, "POST", fmt.Sprintf("/v1/admin/leagues/999/members/%d/remove", b.User.ID), admin.tok(), map[string]string{"note": "x"}, &out)
	if out.Error.Code != "league_not_found" {
		t.Fatalf("missing league: %q", out.Error.Code)
	}

	var d sAdminDetail
	e.must(200, "POST", rm, admin.tok(), map[string]string{"note": "Offensive name"}, &d)
	if len(d.Members) != 1 || d.League.MemberCount != 1 {
		t.Fatalf("after remove: %+v", d)
	}
	b.detail(404, l.ID)
	e.must(409, "POST", rm, admin.tok(), map[string]string{"note": "again"}, &out)
	if out.Error.Code != "not_a_member" {
		t.Fatalf("repeat remove: %q", out.Error.Code)
	}

	var closed sAdminLeague
	e.must(200, "POST", cl, admin.tok(), map[string]string{"note": "Abusive"}, &closed)
	if closed.Status != "closed" || closed.ClosedAt == nil {
		t.Fatalf("closed: %+v", closed)
	}
	e.must(409, "POST", cl, admin.tok(), map[string]string{"note": "again"}, &out)
	if out.Error.Code != "league_closed" {
		t.Fatalf("second close: %q", out.Error.Code)
	}
	// Closed: gone for its members, refuses joins, still visible to staff.
	a.detail(404, l.ID)
	if len(a.leagues()) != 0 {
		t.Fatal("a closed league is still listed")
	}
	e.must(404, "GET", "/v1/leagues/"+l.ID+"/leaderboard", a.tok(), nil, nil)
	if code, _ := c.join(410, l.Invite); code != "closed" {
		t.Fatalf("joining a closed league: %q", code)
	}
	e.must(200, "GET", "/v1/admin/leagues/"+l.ID, ed.AccessToken, nil, &d)
	if d.League.Status != "closed" {
		t.Fatalf("staff still see it: %+v", d)
	}
}

func TestLeagueAuditTrail(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	l := a.makeLeague("Office")
	b.join(200, l.Invite)
	e.must(200, "POST", fmt.Sprintf("/v1/admin/leagues/%s/members/%d/remove", l.ID, b.User.ID), admin.tok(), map[string]string{"note": "spam"}, nil)
	e.must(200, "POST", "/v1/admin/leagues/"+l.ID+"/close", admin.tok(), map[string]string{"note": "done"}, nil)

	rows, err := e.pool.Query(context.Background(), `SELECT action, actor_id, user_id, note FROM league_events WHERE league_id = $1 ORDER BY id`, l.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var action, note string
		var actor, subject *int64
		if err := rows.Scan(&action, &actor, &subject, &note); err != nil {
			t.Fatal(err)
		}
		if action == "removed" && (actor == nil || *actor != admin.User.ID || subject == nil || *subject != b.User.ID || note != "spam") {
			t.Fatalf("removed event: %v %v %q", actor, subject, note)
		}
		got = append(got, action)
	}
	if fmt.Sprint(got) != fmt.Sprint([]string{"created", "joined", "removed", "closed"}) {
		t.Fatalf("events: %v", got)
	}
}

var _ = http.StatusOK
