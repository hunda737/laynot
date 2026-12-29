package server

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"laynot/backend/internal/question"
	"laynot/backend/internal/testutil"
)

// newest is how an app that takes its categories from the server calls; `current` only has the built-in names.
const newest = "?pictures=1&categories=1"

type cCat struct {
	ID       string            `json:"id"`
	Icon     string            `json:"icon"`
	Color    string            `json:"color"`
	Name     map[string]string `json:"name"`
	Hidden   bool              `json:"hidden"`
	Servable int               `json:"servable"`
	Playable bool              `json:"playable"`
	Answered int               `json:"answered"`
	Counts   map[string]int    `json:"counts"`
	Needed   int               `json:"needed"`
	Used     bool              `json:"used"`
}

type cList struct {
	Categories []cCat `json:"categories"`
	Topics     []cCat `json:"topics"`
}

func ids(list []cCat) []string {
	out := []string{}
	for _, c := range list {
		out = append(out, c.ID)
	}
	return out
}

func find(list []cCat, id string) *cCat {
	for i := range list {
		if list[i].ID == id {
			return &list[i]
		}
	}
	return nil
}

func (e *env) cats(path, tok string) []cCat {
	e.t.Helper()
	var l cList
	e.must(200, "GET", path, tok, nil, &l)
	return append(l.Categories, l.Topics...)
}

func (e *env) addCategory(tok, en string) cCat {
	e.t.Helper()
	var c cCat
	e.must(201, "POST", "/v1/admin/categories", tok, map[string]any{
		"name": map[string]string{"en": en, "am": "አዲስ " + en}, "icon": "star", "color": "orange"}, &c)
	return c
}

func (e *env) hide(tok, id string, hidden bool) {
	e.t.Helper()
	e.must(200, "PATCH", "/v1/admin/categories/"+id, tok, map[string]any{"hidden": hidden}, nil)
}

// fill imports n questions into a category from a CSV and publishes them. Their ids come back in order.
func (e *env) fill(tok, category string, n int, daily bool) []string {
	e.t.Helper()
	var b strings.Builder
	b.WriteString("category,difficulty,daily,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am\n")
	for i := range n {
		fmt.Fprintf(&b, "%s,%s,%t,%s question %d %t,ጥያቄ %d,a,a,b,b,c,c,d,d,f,f\n", category, []string{"easy", "medium", "hard"}[i%3], daily, category, i, daily, i)
	}
	if status, rep := e.postCSV("/v1/admin/questions/import", tok, b.String()); rep.Created != n {
		e.t.Fatalf("import into %s: %d %+v", category, status, rep)
	}
	return e.column(`UPDATE questions SET status = 'published', published_at = now()
		WHERE category_id = $1 AND daily_eligible = $2 RETURNING id`, category, daily)
}

func (e *env) wantCode(want int, code, method, path, tok string, body any) {
	e.t.Helper()
	var fail apiErr
	e.must(want, method, path, tok, body, &fail)
	if fail.Error.Code != code {
		e.t.Fatalf("%s %s: code %q, want %q", method, path, fail.Error.Code, code)
	}
}

func TestCategoryRolesAndValidation(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	admin, editor, player := s.admin.AccessToken, s.editor.AccessToken, s.player.AccessToken
	name := func(en, am string) map[string]string { return map[string]string{"en": en, "am": am} }
	good := map[string]any{"name": name("Art & Design", "ጥበብ"), "icon": "color-palette", "color": "indigo"}
	order := map[string]any{"ids": []string{}}

	for _, r := range []struct {
		method, path string
		body         any
	}{{"POST", "", good}, {"PATCH", "/science", good}, {"PUT", "/order", order}, {"DELETE", "/science", nil}} {
		e.must(401, r.method, "/v1/admin/categories"+r.path, "", r.body, nil)
		e.must(403, r.method, "/v1/admin/categories"+r.path, player, r.body, nil)
		e.must(403, r.method, "/v1/admin/categories"+r.path, editor, r.body, nil)
	}
	e.must(403, "GET", "/v1/admin/categories", player, nil, nil)

	sci := find(e.cats("/v1/admin/categories", editor), "science")
	if sci == nil || sci.Counts["published"] == 0 || sci.Counts["draft"] != 0 || !sci.Used || sci.Needed != question.MinPlayable || sci.Color != "cyan" {
		t.Fatalf("science for staff: %+v", sci)
	}

	for _, c := range []struct {
		code string
		body map[string]any
	}{
		{"category_incomplete", map[string]any{"name": name("Art", "ጥበብ")}},
		{"name_invalid", map[string]any{"name": name("Art", " "), "icon": "star", "color": "red"}},
		{"name_invalid", map[string]any{"name": name(strings.Repeat("a", 41), "ጥበብ"), "icon": "star", "color": "red"}},
		{"name_invalid", map[string]any{"name": name("ጥበብ", "ጥበብ"), "icon": "star", "color": "red"}},
		{"icon_invalid", map[string]any{"name": name("Art", "ጥበብ"), "icon": "nope", "color": "red"}},
		{"color_invalid", map[string]any{"name": name("Art", "ጥበብ"), "icon": "star", "color": "#fff"}},
	} {
		e.wantCode(400, c.code, "POST", "/v1/admin/categories", admin, c.body)
	}
	e.wantCode(409, "name_taken", "POST", "/v1/admin/categories", admin, map[string]any{"name": name("SCIENCE", "ሌላ"), "icon": "star", "color": "red"})

	var c cCat
	e.must(201, "POST", "/v1/admin/categories", admin, good, &c)
	if c.ID != "artdesign" || !c.Hidden || c.Used || c.Playable {
		t.Fatalf("new category: %+v", c)
	}
	// The same letters make another id, and what games call "any category" is never one.
	if c = e.addCategory(admin, "Art Design"); c.ID != "artdesign2" {
		t.Fatalf("id %q", c.ID)
	}
	if c = e.addCategory(admin, "Mixed"); c.ID != "mixed2" {
		t.Fatalf("id %q", c.ID)
	}

	// A rename keeps the id, and what isn't sent stays.
	e.must(200, "PATCH", "/v1/admin/categories/artdesign", admin, map[string]any{"name": name("Painting", "ሥዕል")}, &c)
	if c.ID != "artdesign" || c.Name["en"] != "Painting" || c.Icon != "color-palette" || c.Color != "indigo" || !c.Hidden {
		t.Fatalf("renamed: %+v", c)
	}
	e.wantCode(409, "name_taken", "PATCH", "/v1/admin/categories/artdesign", admin, map[string]any{"name": name("Books", "ሥዕል")})
	e.must(404, "PATCH", "/v1/admin/categories/nope", admin, good, nil)
	e.must(404, "DELETE", "/v1/admin/categories/nope", admin, nil, nil)
}

func TestCategoryOrder(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	admin := s.admin.AccessToken
	was := ids(e.cats("/v1/admin/categories", admin))
	next := slices.Clone(was)
	slices.Reverse(next)
	put := func(want int, list []string) {
		t.Helper()
		e.must(want, "PUT", "/v1/admin/categories/order", admin, map[string]any{"ids": list}, nil)
	}
	put(200, next)
	if got := ids(e.cats("/v1/categories"+newest, "")); !slices.Equal(got, next) {
		t.Fatalf("order for players: %v", got)
	}
	put(409, next[1:])
	put(409, append(slices.Clone(next[1:]), next[1]))
	put(409, append(slices.Clone(next), "nope"))

	// Loading the bank again adds what is missing and leaves staff's work alone.
	e.must(200, "PATCH", "/v1/admin/categories/science", admin, map[string]any{"name": map[string]string{"en": "Nature", "am": "ተፈጥሮ"}, "color": "red"}, nil)
	e.hide(admin, "books", true)
	if _, err := question.Seed(context.Background(), e.pool, filepath.Join(testutil.ModuleRoot(t), "seed", "questions.json"), true); err != nil {
		t.Fatal(err)
	}
	list := e.cats("/v1/admin/categories", admin)
	if sci := find(list, "science"); !slices.Equal(ids(list), next) || sci.Name["en"] != "Nature" || sci.Color != "red" || !find(list, "books").Hidden {
		t.Fatalf("the seed undid staff's changes: %+v", list)
	}
}

func TestCategoryDeleteOnlyWhenNeverUsed(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	admin, editor := s.admin.AccessToken, s.editor.AccessToken
	del := func(want int, id string) {
		t.Helper()
		e.must(want, "DELETE", "/v1/admin/categories/"+id, admin, nil, nil)
	}
	uid := s.player.User.ID

	del(204, e.addCategory(admin, "Unused").ID)
	del(409, "science")

	// A question that was only there once is still in its history.
	c := e.addCategory(admin, "Moved")
	q := newQuestion()
	q["category"] = c.ID
	var made struct{ ID string }
	e.must(201, "POST", "/v1/admin/questions", editor, q, &made)
	del(409, c.ID)
	e.must(200, "PATCH", "/v1/admin/questions/"+made.ID, editor, map[string]any{"category": "books"}, nil)
	del(409, c.ID)

	for i, sql := range []string{
		`INSERT INTO player_category (user_id, category_id) VALUES ($1, $2)`,
		`INSERT INTO topic_rounds (user_id, category_id, mode, items, created_at) VALUES ($1, $2, 'auto', '[]', now())`,
		`INSERT INTO duels (challenger_id, category, open, level, questions, created_at, updated_at, expires_at) VALUES ($1, $2, true, 'mixed', '[]', now(), now(), now())`,
		`INSERT INTO room_games (game_id, code, host_id, category, max_players, question_count, created_at, started_at, ended_at, ended, player_count) VALUES ('g1', '1234', $1, $2, 8, 10, now(), now(), now(), 'finished', 1)`,
	} {
		c := e.addCategory(admin, "Used "+string(rune('a'+i)))
		if _, err := e.pool.Exec(context.Background(), sql, uid, c.ID); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		e.wantCode(409, "category_used", "DELETE", "/v1/admin/categories/"+c.ID, admin, nil)
	}
}

func TestTheLastCategoryStaysShown(t *testing.T) {
	e := newEnv(t)
	e.seed()
	admin := e.liveStaff().admin.AccessToken
	all := ids(e.cats("/v1/admin/categories", admin))
	for _, id := range all[1:] {
		e.hide(admin, id, true)
	}
	e.wantCode(409, "last_category", "PATCH", "/v1/admin/categories/"+all[0], admin, map[string]any{"hidden": true})
}

// A new category goes from the portal, through a CSV, into every game.
func TestANewCategoryReachesEveryGame(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	admin, editor := s.admin.AccessToken, s.editor.AccessToken
	a, b := e.refUser(11, "Hana"), e.refUser(12, "Dawit")
	a.addFriend(201, b.code())
	c := e.addCategory(admin, "Coffee")
	filled := e.fill(editor, c.ID, 45, false)
	daily := e.fill(editor, c.ID, 5, true)
	if !strings.HasPrefix(filled[0], "cof-") {
		t.Fatalf("id %q", filled[0])
	}

	// Not shown yet: players are not told about it, and staff see what it would have.
	if find(e.cats("/v1/categories"+newest, ""), c.ID) != nil || find(e.cats("/v1/topics"+newest, a.tok()), c.ID) != nil {
		t.Fatal("a category that was never shown reached players")
	}
	if st := find(e.cats("/v1/admin/categories", editor), c.ID); st.Servable != 45 || st.Playable || st.Counts["published"] != 50 {
		t.Fatalf("for staff: %+v", st)
	}
	e.hide(admin, c.ID, false)

	got := find(e.cats("/v1/categories"+newest, ""), c.ID)
	if got == nil || !got.Playable || got.Color != "orange" || got.Icon != "star" || got.Name["en"] != "Coffee" {
		t.Fatalf("for players: %+v", got)
	}
	var list struct{ Total int }
	e.must(200, "GET", "/v1/admin/questions?category="+c.ID, editor, nil, &list)
	if list.Total != 50 {
		t.Fatalf("the question filter finds %d", list.Total)
	}
	var round roundT
	e.must(200, "POST", "/v1/topics/"+c.ID+"/rounds"+newest, a.tok(), map[string]any{}, &round)
	if round.Category != c.ID || len(round.Items) != 10 {
		t.Fatalf("round: %+v", round)
	}

	// A duel: the content comes from the server, for its two players only.
	var d dDuel
	e.must(201, "POST", "/v1/duels"+newest, a.tok(), map[string]any{"category": c.ID, "opponent": map[string]any{"friendId": b.code()}}, &d)
	var content struct {
		Questions []struct {
			ID, Category string
			Text         map[string]string
			Choices      []map[string]string
		}
	}
	e.must(200, "GET", "/v1/duels/"+d.ID+"/questions"+newest, b.tok(), nil, &content)
	if len(content.Questions) != 5 {
		t.Fatalf("duel content: %+v", content)
	}
	for i, q := range content.Questions {
		if q.ID != d.Questions[i] || q.Category != c.ID || q.Text["en"] == "" || len(q.Choices) != 4 {
			t.Fatalf("duel question %d: %+v", i, q)
		}
	}
	e.must(404, "GET", "/v1/duels/"+d.ID+"/questions"+newest, s.player.AccessToken, nil, nil)
	e.must(401, "GET", "/v1/duels/"+d.ID+"/questions"+newest, "", nil, nil)

	// The Daily Challenge, and a live pool.
	day := "2026-11-28"
	var view dayView
	e.must(200, "PUT", "/v1/admin/daily/"+day, editor, map[string]any{"questionIds": daily[:2]}, &view)
	if len(view.Items) != 2 || view.has("hidden") {
		t.Fatalf("daily: %+v", view)
	}
	p := e.newPool(editor, "Coffee night")
	if ch := e.poolAdd(editor, p.ID, filled[:12]...); len(ch.Done) != 12 {
		t.Fatalf("pool: %+v", ch)
	}
	var room rInfo
	e.must(201, "POST", "/v1/rooms"+newest, admin, map[string]any{"category": c.ID}, &room)
	var opts struct{ Categories []cCat }
	e.must(200, "GET", "/v1/rooms/options"+newest, admin, nil, &opts)
	if find(opts.Categories, c.ID) == nil {
		t.Fatal("not among a room's topics")
	}
}

func TestAHiddenCategoryIsInNoNewGame(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	admin, editor := s.admin.AccessToken, s.editor.AccessToken
	a, b := e.refUser(11, "Hana"), e.refUser(12, "Dawit")
	a.addFriend(201, b.code())
	const cat = "science"
	in := e.column(`SELECT id FROM questions WHERE category_id = 'science'`)
	pooled := e.categoryIDs(cat, "", 10)
	pool := e.newPool(editor, "Science night")
	e.poolAdd(editor, pool.ID, pooled...)
	usable := func() (p struct{ Usable, Paused int }) {
		e.must(200, "GET", "/v1/admin/live-pools/"+itoa(pool.ID), editor, nil, &p)
		return p
	}

	// What is running when it is hidden: a round, a duel, a room, an approved day and a draft.
	var round roundT
	e.must(200, "POST", "/v1/topics/science/rounds"+newest, a.tok(), map[string]any{}, &round)
	var duel dDuel
	e.must(201, "POST", "/v1/duels"+newest, a.tok(), map[string]any{"category": cat, "opponent": map[string]any{"friendId": b.code()}}, &duel)
	var room rInfo
	e.must(201, "POST", "/v1/rooms"+newest, admin, map[string]any{"category": cat}, &room)
	dailySci := e.column(`SELECT id FROM questions WHERE category_id = 'science' AND daily_eligible AND status = 'published' ORDER BY ord LIMIT 2`)
	today, later := "2026-11-26", "2026-11-28"
	for i, day := range []string{today, later} {
		e.must(200, "PUT", "/v1/admin/daily/"+day, editor, map[string]any{"questionIds": dailySci[i : i+1]}, nil)
		e.must(200, "POST", "/v1/admin/daily/"+day+"/autofill", editor, nil, nil)
	}
	e.must(200, "POST", "/v1/admin/daily/"+today+"/approve", editor, nil, nil)

	if p := usable(); p.Usable != 10 || p.Paused != 0 {
		t.Fatalf("pool before: %+v", p)
	}
	e.hide(admin, cat, true)

	// The lists.
	got := find(e.cats("/v1/categories"+newest, ""), cat)
	if got == nil || !got.Hidden || got.Playable || got.Servable != 0 {
		t.Fatalf("a category once shown stays, marked hidden: %+v", got)
	}
	if find(e.cats("/v1/categories"+current, ""), cat) != nil || find(e.cats("/v1/topics"+newest, b.tok()), cat) != nil {
		t.Fatal("still listed")
	}
	var opts struct{ Categories []cCat }
	e.must(200, "GET", "/v1/rooms/options"+newest, admin, nil, &opts)
	if find(opts.Categories, cat) != nil {
		t.Fatal("still among a room's topics")
	}

	// New games by name.
	e.wantCode(409, "category_unavailable", "POST", "/v1/topics/science/rounds"+newest, b.tok(), map[string]any{})
	e.wantCode(409, "category_unavailable", "POST", "/v1/duels"+newest, b.tok(), map[string]any{"category": cat, "opponent": map[string]any{"open": true}})
	e.wantCode(400, "topic_invalid", "POST", "/v1/rooms"+newest, admin, map[string]any{"category": cat})

	// New games of anything.
	none := func(what string, list []string) {
		t.Helper()
		if len(list) == 0 {
			t.Fatalf("%s: nothing picked", what)
		}
		for _, id := range list {
			if slices.Contains(in, id) {
				t.Fatalf("%s picked %s", what, id)
			}
		}
	}
	q, ctx := e.deps.Questions, context.Background()
	picked, err := q.PickIDs(ctx, "mixed", "mixed", 1000)
	if err != nil {
		t.Fatal(err)
	}
	none("a duel", picked)
	for _, topic := range []question.LiveTopic{{}, {PoolID: pool.ID}} {
		live, err := q.LiveQuestions(ctx, topic, 50)
		if err != nil {
			t.Fatal(err)
		}
		var list []string
		for _, x := range live {
			list = append(list, x.ID)
		}
		none(fmt.Sprintf("a room %+v", topic), list)
	}
	if p := usable(); p.Usable != 0 || p.Paused != 10 {
		t.Fatalf("pool after: %+v", p)
	}
	var practice struct{ Questions []struct{ ID string } }
	for range 5 {
		e.must(200, "GET", "/v1/practice?n=20&pictures=1&categories=1", b.tok(), nil, &practice)
		for _, x := range practice.Questions {
			none("practice", []string{x.ID})
		}
	}
	if skip, err := q.PooledIDs(ctx); err != nil || len(skip) != len(in) {
		t.Fatalf("the bot must skip all %d, got %d (%v)", len(in), len(skip), err)
	}
	var cands candidateList
	e.must(200, "GET", "/v1/admin/daily/2026-11-29/candidates?category=science", editor, nil, &cands)
	if cands.Total != 0 {
		t.Fatalf("%d can still be picked for a day", cands.Total)
	}

	// The draft says why it can't be approved; the approved day stays and plays.
	var view dayView
	e.must(200, "GET", "/v1/admin/daily/"+later, editor, nil, &view)
	if !view.has("hidden") {
		t.Fatalf("no warning: %+v", view.Warnings)
	}
	if n := e.column(`SELECT day::text FROM daily_sets WHERE warnings @> '[{"code":"hidden"}]' ORDER BY day`); len(n) != 2 {
		t.Fatalf("days warned in the schedule: %v", n)
	}
	e.wantCode(400, "daily_invalid", "POST", "/v1/admin/daily/"+later+"/approve", editor, nil)
	var next struct{ Question struct{ Total int } }
	e.must(200, "POST", "/v1/daily/next"+newest, b.tok(), nil, &next)
	if next.Question.Total != 10 {
		t.Fatalf("today's set has %d", next.Question.Total)
	}

	// The round goes on to its end, but no new one follows.
	pl := &player{e: e, b: bank(t), tok: a.tok()}
	var again roundT
	e.must(200, "POST", "/v1/topics/science/rounds"+newest, a.tok(), map[string]any{}, &again)
	if !again.Resumed || again.RoundID != round.RoundID {
		t.Fatalf("not resumed: %+v", again)
	}
	var last ansT
	for i, it := range round.Items {
		last = pl.answer(round.RoundID, i, pickFor(pl.b, it, true))
	}
	if !last.Finished || last.Next != nil {
		t.Fatalf("the end: %+v", last)
	}
	if mine := find(e.cats("/v1/topics"+newest, a.tok()), cat); mine == nil || !mine.Hidden || mine.Playable || mine.Answered != 10 {
		t.Fatalf("their results: %+v", mine)
	}

	// So do the duel and the room.
	e.must(200, "GET", "/v1/duels/"+duel.ID+"/questions"+newest, b.tok(), nil, nil)
	a.play(200, duel.ID, allRight(1000))
	b.play(200, duel.ID, allWrong())
	e.must(200, "GET", "/v1/rooms/"+room.Code+newest, b.tok(), nil, nil)

	// Showing it again brings everything back.
	e.hide(admin, cat, false)
	if p := usable(); p.Usable != 10 || p.Paused != 0 {
		t.Fatalf("pool shown again: %+v", p)
	}
	e.must(200, "POST", "/v1/admin/daily/"+later+"/approve", editor, nil, nil)
}

// Copies of the app from before the list came from the server have no name for a new category, and look a duel's
// questions up in the bank they were built with.
func TestAppsFromBeforeFlexibleCategories(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	admin, editor := s.admin.AccessToken, s.editor.AccessToken
	a, b := e.refUser(11, "Hana"), e.refUser(12, "Dawit")
	a.addFriend(201, b.code())
	c := e.addCategory(admin, "Coffee")
	filled := e.fill(editor, c.ID, 45, false)
	e.hide(admin, c.ID, false)

	for query, want := range map[string]int{"": 8, current: 10, newest: 11} {
		if n := len(e.cats("/v1/categories"+query, "")); n != want {
			t.Errorf("%q: %d categories, want %d", query, n, want)
		}
		if n := len(e.cats("/v1/topics"+query, a.tok())); n != want {
			t.Errorf("%q: %d topics, want %d", query, n, want)
		}
	}

	sep := map[string]string{"": "?", current: "&", newest: "&"}
	for query, want := range map[string]string{"": "general", current: "general", newest: "coffee"} {
		var practice struct{ Questions []struct{ Category string } }
		e.must(200, "GET", "/v1/practice"+query+sep[query]+"category=coffee&n=3", a.tok(), nil, &practice)
		if len(practice.Questions) != 3 || practice.Questions[0].Category != want {
			t.Errorf("%q: practice says %+v, want %s", query, practice.Questions, want)
		}
	}

	// Duels.
	body := map[string]any{"category": c.ID, "opponent": map[string]any{"friendId": b.code()}}
	for _, query := range []string{"", current} {
		e.wantCode(409, "not_enough_questions", "POST", "/v1/duels"+query, a.tok(), body)
	}
	var d dDuel
	e.must(201, "POST", "/v1/duels"+newest, a.tok(), body, &d)
	var list struct{ Duels []dDuel }
	for query, want := range map[string]int{"": 0, current: 0, newest: 1} {
		e.must(200, "GET", "/v1/duels"+query, b.tok(), nil, &list)
		if len(list.Duels) != want {
			t.Errorf("%q: %d duels, want %d", query, len(list.Duels), want)
		}
	}
	e.wantCode(410, "update_required", "GET", "/v1/duels/"+d.ID+"/questions"+current, b.tok(), nil)

	// A live room: everyone plays the same questions, under a name their copy has.
	var room rInfo
	e.must(201, "POST", "/v1/rooms"+newest, admin, map[string]any{"category": c.ID}, &room)
	host := e.joinAs(room.Code, newest, admin)
	old := e.joinAs(room.Code, current, b.tok())
	lobby := func(m map[string]any) bool { return m["phase"] == "lobby" }
	if m := host.state("the host's lobby", lobby); m["topic"].(map[string]any)["category"] != "coffee" {
		t.Errorf("host's topic: %v", m["topic"])
	}
	if m := old.state("the old copy's lobby", lobby); m["topic"] != nil {
		t.Errorf("old copy's topic: %v", m["topic"])
	}
	host.send(map[string]any{"type": "start"})
	category := func(s *rSocket) any {
		return s.state("the first question", phaseIs("question", 0))["question"].(map[string]any)["category"]
	}
	if got := category(host); got != "coffee" {
		t.Errorf("host's question is %v", got)
	}
	if got := category(old); got != "general" {
		t.Errorf("old copy's question is %v", got)
	}

	// The Daily Challenge.
	exec := func(sql string, args ...any) {
		if _, err := e.pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO daily_sets (day, items, status) VALUES ('2026-11-26', jsonb_build_array(jsonb_build_object('questionId', $1::text)), 'approved')`, filled[0])
	var next struct{ Question struct{ Category string } }
	for query, want := range map[string]string{current: "general", newest: "coffee"} {
		e.must(200, "POST", "/v1/daily/next"+query, a.tok(), nil, &next)
		if next.Question.Category != want {
			t.Errorf("%q: the daily question is %q, want %q", query, next.Question.Category, want)
		}
	}
}

// joinAs joins a room as a copy of the app that calls with query.
func (e *env) joinAs(code, query, token string) *rSocket {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/v1/rooms/"+code+"/live"+query, nil)
	if err != nil {
		e.t.Fatal(err)
	}
	s := e.readRoom(ws)
	s.send(map[string]any{"type": "join", "token": token})
	return s
}

func TestFlagsStillNeedAPictureAfterARename(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	e.must(200, "PATCH", "/v1/admin/categories/flags", s.admin.AccessToken, map[string]any{"name": map[string]string{"en": "Banners", "am": "ባንዲራ"}}, nil)
	q := newQuestion()
	q["category"] = "flags"
	e.wantCode(400, "question_invalid", "POST", "/v1/admin/questions", s.editor.AccessToken, q)
	q["picture"] = flagKey(t, "et")
	e.must(201, "POST", "/v1/admin/questions", s.editor.AccessToken, q, nil)
}
