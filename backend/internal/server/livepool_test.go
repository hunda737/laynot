package server

import (
	"context"
	"sync"
	"testing"
	"time"

	"laynot/backend/internal/room"
	"laynot/backend/internal/question"
)

// --- helpers ---------------------------------------------------------------------------------

type lPool struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Active    bool   `json:"active"`
	Questions int    `json:"questions"`
	Usable    int    `json:"usable"`
}

type lChange struct {
	Done   []string                    `json:"done"`
	Failed []struct{ ID, Code string } `json:"failed"`
	Hides  []struct{ ID string }       `json:"hides"`
}

type lStaff struct{ admin, editor, player session }

func (e *env) liveStaff() lStaff {
	e.t.Helper()
	s := lStaff{e.phoneLogin("0944200001"), e.phoneLogin("0944200002"), e.phoneLogin("0944200003")}
	e.promote(s.admin.User.ID, "admin")
	e.promote(s.editor.User.ID, "editor")
	return s
}

func (e *env) newPool(tok, name string) lPool {
	e.t.Helper()
	var p lPool
	e.must(201, "POST", "/v1/admin/live-pools", tok, map[string]any{"name": name}, &p)
	return p
}

func (e *env) poolAdd(tok string, pool int64, ids ...string) lChange {
	e.t.Helper()
	var out lChange
	e.must(200, "POST", "/v1/admin/live-pools/"+itoa(pool)+"/questions", tok, map[string]any{"ids": ids}, &out)
	return out
}

func (e *env) column(sql string, args ...any) []string {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), sql, args...)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, s)
	}
	return out
}

// categoryIDs is a category's published questions that aren't reserved for the Daily Challenge.
func (e *env) categoryIDs(category, level string, n int) []string {
	e.t.Helper()
	ids := e.column(`SELECT id FROM questions WHERE category_id = $1 AND ($2 = '' OR difficulty = $2)
		AND status = 'published' AND NOT daily_eligible ORDER BY ord LIMIT $3`, category, level, n)
	if level != "" && len(ids) < n {
		e.t.Fatalf("only %d %s %s questions", len(ids), level, category)
	}
	return ids
}

// bigCategory is a category Topic Play offers, with more than the minimum to spare.
func (e *env) bigCategory() string {
	e.t.Helper()
	got := e.column(`SELECT category_id FROM questions WHERE status = 'published' AND NOT daily_eligible AND picture = '' AND category_id <> 'capitals'
		GROUP BY 1 HAVING count(*) BETWEEN 40 AND 500 ORDER BY count(*) DESC, 1`)
	if len(got) == 0 {
		e.t.Fatal("no category big enough")
	}
	return got[0]
}

func liveIDs(t *testing.T, e *env, pool int64, category string) []string {
	t.Helper()
	list, err := e.deps.Questions.LiveQuestions(context.Background(), question.LiveTopic{PoolID: pool, Category: category}, room.DefaultQuestions)
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, len(list))
	rank := map[string]int{"easy": 0, "medium": 1, "hard": 2}
	seen := map[string]bool{}
	for i, q := range list {
		ids[i] = q.ID
		if seen[q.ID] {
			t.Fatalf("%s twice", q.ID)
		}
		seen[q.ID] = true
		if i > 0 && rank[q.Difficulty] < rank[list[i-1].Difficulty] {
			t.Fatalf("not easy to hard: %+v", list)
		}
	}
	if len(ids) != 7 {
		t.Fatalf("%d questions", len(ids))
	}
	return ids
}

func within(ids, set []string) int {
	in := map[string]bool{}
	for _, id := range set {
		in[id] = true
	}
	n := 0
	for _, id := range ids {
		if in[id] {
			n++
		}
	}
	return n
}

// --- pools -----------------------------------------------------------------------------------

func TestLivePoolEndpoints(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	base := "/v1/admin/live-pools"

	for _, r := range [][2]string{{"GET", base}, {"POST", base}, {"GET", base + "/1"}, {"PATCH", base + "/1"}, {"DELETE", base + "/1"},
		{"POST", base + "/1/activate"}, {"POST", base + "/1/deactivate"}, {"GET", base + "/1/questions"},
		{"POST", base + "/1/questions"}, {"POST", base + "/1/questions/remove"}} {
		e.must(401, r[0], r[1], "", map[string]any{}, nil)
		e.must(403, r[0], r[1], s.player.AccessToken, map[string]any{}, nil)
	}

	a := e.newPool(s.editor.AccessToken, "  Finals night ")
	if a.Name != "Finals night" || a.Active {
		t.Fatalf("%+v", a)
	}
	var eb apiErr
	e.must(409, "POST", base, s.admin.AccessToken, map[string]any{"name": "FINALS NIGHT"}, &eb)
	if eb.Error.Code != "name_taken" {
		t.Fatalf("%+v", eb)
	}
	e.must(400, "POST", base, s.admin.AccessToken, map[string]any{"name": " "}, nil)
	b := e.newPool(s.admin.AccessToken, "School cup")

	ids := e.categoryIDs("science", "", 3)
	e.poolAdd(s.editor.AccessToken, a.ID, ids...)
	if again := e.poolAdd(s.editor.AccessToken, a.ID, ids[0]); len(again.Done) != 1 || len(again.Failed) != 0 {
		t.Fatalf("adding twice: %+v", again)
	}
	var got lPool
	e.must(200, "GET", base+"/"+itoa(a.ID), s.editor.AccessToken, nil, &got)
	if got.Questions != 3 || got.Usable != 3 {
		t.Fatalf("%+v", got)
	}

	var list struct {
		Questions []struct {
			ID        string                  `json:"id"`
			LivePools []struct{ Name string } `json:"livePools"`
		} `json:"questions"`
		Total int `json:"total"`
	}
	e.must(200, "GET", base+"/"+itoa(a.ID)+"/questions", s.editor.AccessToken, nil, &list)
	if list.Total != 3 || len(list.Questions[0].LivePools) != 1 || list.Questions[0].LivePools[0].Name != "Finals night" {
		t.Fatalf("%+v", list)
	}
	var detail struct {
		LivePools []struct{ ID int64 } `json:"livePools"`
	}
	e.must(200, "GET", "/v1/admin/questions/"+ids[0], s.editor.AccessToken, nil, &detail)
	if len(detail.LivePools) != 1 || detail.LivePools[0].ID != a.ID {
		t.Fatalf("%+v", detail)
	}

	// The active pool can't be deleted, only one is active, and deleting a pool releases its questions.
	e.must(200, "POST", base+"/"+itoa(a.ID)+"/activate", s.editor.AccessToken, map[string]any{}, nil)
	var wg sync.WaitGroup
	for range 4 {
		for _, id := range []int64{a.ID, b.ID} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				e.call("POST", base+"/"+itoa(id)+"/activate", s.editor.AccessToken, map[string]any{}, nil)
			}()
		}
	}
	wg.Wait()
	if n := e.column(`SELECT id::text FROM live_pools WHERE active`); len(n) != 1 {
		t.Fatalf("active pools: %v", n)
	}
	e.must(200, "POST", base+"/"+itoa(a.ID)+"/activate", s.editor.AccessToken, map[string]any{}, nil)
	eb = apiErr{}
	e.must(409, "DELETE", base+"/"+itoa(a.ID), s.editor.AccessToken, nil, &eb)
	if eb.Error.Code != "pool_active" {
		t.Fatalf("%+v", eb)
	}
	e.must(200, "POST", base+"/"+itoa(a.ID)+"/deactivate", s.editor.AccessToken, map[string]any{}, nil)
	e.must(204, "DELETE", base+"/"+itoa(a.ID), s.editor.AccessToken, nil, nil)
	e.must(404, "GET", base+"/"+itoa(a.ID), s.editor.AccessToken, nil, nil)
	if n := e.column(`SELECT question_id FROM live_pool_questions`); len(n) != 0 {
		t.Fatalf("left behind: %v", n)
	}
}

func TestLivePoolRefusals(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.newPool(s.editor.AccessToken, "A")

	var draft qBody
	e.must(201, "POST", "/v1/admin/questions", s.editor.AccessToken, newQuestion(), &draft)
	general := e.categoryIDs("science", "", 3)
	daily := e.column(`SELECT id FROM questions WHERE daily_eligible AND status = 'published' ORDER BY ord LIMIT 1`)[0]
	expired, scheduled, retired := general[0], general[1], general[2]
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE questions SET status = 'retired' WHERE id = $1`, retired); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE questions SET expires_at = $2 WHERE id = $1`, expired, e.now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO daily_sets (day, items) VALUES ($1::date, jsonb_build_array(jsonb_build_object('questionId', $2::text)))`,
		e.now().AddDate(0, 0, 2).Format("2006-01-02"), scheduled); err != nil {
		t.Fatal(err)
	}

	got := e.poolAdd(s.editor.AccessToken, p.ID, "nope-1", retired, expired, daily, scheduled)
	want := []string{"not_found", "retired", "expired", "daily", "scheduled"}
	if len(got.Done) != 0 || len(got.Failed) != len(want) {
		t.Fatalf("%+v", got)
	}
	for i, code := range want {
		if got.Failed[i].Code != code {
			t.Fatalf("failure %d = %+v, want %s", i, got.Failed[i], code)
		}
	}
	// A draft can be reserved before it is published.
	if got := e.poolAdd(s.editor.AccessToken, p.ID, draft.ID); len(got.Done) != 1 {
		t.Fatalf("draft: %+v", got)
	}
	e.must(400, "POST", "/v1/admin/live-pools/"+itoa(p.ID)+"/questions", s.editor.AccessToken, map[string]any{"ids": []string{}}, nil)
	e.must(400, "POST", "/v1/admin/live-pools/"+itoa(p.ID)+"/questions", s.editor.AccessToken, map[string]any{"ids": make([]string, 501)}, nil)
	e.must(404, "POST", "/v1/admin/live-pools/999/questions", s.editor.AccessToken, map[string]any{"ids": []string{daily}}, nil)
}

// A pooled question is for rooms only.
func TestPooledQuestionsAreReserved(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.newPool(s.editor.AccessToken, "A")
	category := e.bigCategory()
	all := e.categoryIDs(category, "", 500)
	pooled, left := all[3:], all[:3]

	// A dry run says what would happen and changes nothing.
	var dry lChange
	e.must(200, "POST", "/v1/admin/live-pools/"+itoa(p.ID)+"/questions", s.editor.AccessToken, map[string]any{"ids": pooled, "dryRun": true}, &dry)
	if len(dry.Done) != len(pooled) || len(dry.Hides) != 1 || dry.Hides[0].ID != category {
		t.Fatalf("dry run: done %d hides %+v", len(dry.Done), dry.Hides)
	}
	if n := e.column(`SELECT question_id FROM live_pool_questions`); len(n) != 0 {
		t.Fatalf("a dry run added %d", len(n))
	}
	if added := e.poolAdd(s.editor.AccessToken, p.ID, pooled...); len(added.Hides) != 1 {
		t.Fatalf("%+v", added.Hides)
	}

	// Practice.
	var practice struct {
		Questions []struct{ ID string } `json:"questions"`
	}
	e.must(200, "GET", "/v1/practice?n=20&category="+category, s.player.AccessToken, nil, &practice)
	if len(practice.Questions) != len(left) {
		t.Fatalf("practice served %d, want %d", len(practice.Questions), len(left))
	}
	for _, q := range practice.Questions {
		if within([]string{q.ID}, pooled) != 0 {
			t.Fatalf("practice served pooled %s", q.ID)
		}
	}
	// Duels pick through PickIDs.
	ids, err := e.deps.Questions.PickIDs(context.Background(), category, "mixed", 500)
	if err != nil || len(ids) != len(left) || within(ids, pooled) != 0 {
		t.Fatalf("duel pick: %d %v", len(ids), err)
	}
	// Topic Play and the category counts.
	var cats struct {
		Categories []struct {
			ID       string `json:"id"`
			Servable int    `json:"servable"`
			Playable bool   `json:"playable"`
		} `json:"categories"`
	}
	e.must(200, "GET", "/v1/categories", s.player.AccessToken, nil, &cats)
	for _, c := range cats.Categories {
		if c.ID == category && (c.Servable > len(left) || c.Playable) {
			t.Fatalf("%+v", c)
		}
	}
	e.must(409, "POST", "/v1/topics/"+category+"/rounds", s.player.AccessToken, map[string]any{}, nil)

	// Daily Challenge: a pooled question can't be reserved for it, and isn't offered to it.
	var eb apiErr
	e.must(409, "PATCH", "/v1/admin/questions/"+pooled[0], s.admin.AccessToken, map[string]any{"daily": true}, &eb)
	if eb.Error.Code != "in_live_pool" {
		t.Fatalf("%+v", eb)
	}
	// Even a flag set some other way (a re-seed) doesn't get it in.
	if _, err := e.pool.Exec(context.Background(), `UPDATE questions SET daily_eligible = true WHERE id = $1`, pooled[0]); err != nil {
		t.Fatal(err)
	}
	day := e.now().AddDate(0, 0, 1).Format("2006-01-02")
	var cands struct {
		Questions []struct{ ID string } `json:"questions"`
	}
	e.must(200, "GET", "/v1/admin/daily/"+day+"/candidates?category="+category+"&q="+pooled[0], s.editor.AccessToken, nil, &cands)
	if len(cands.Questions) != 0 {
		t.Fatalf("candidates: %+v", cands.Questions)
	}
	eb = apiErr{}
	e.must(400, "PUT", "/v1/admin/daily/"+day, s.editor.AccessToken, map[string]any{"questionIds": []string{pooled[0]}}, &eb)
	if eb.Error.Code != "daily_invalid" {
		t.Fatalf("%+v", eb)
	}

	// The bot reads the list with its secret.
	e.must(401, "GET", "/v1/internal/live-pools/questions", "", nil, nil)
	e.must(401, "GET", "/v1/internal/live-pools/questions", s.admin.AccessToken, nil, nil)
	var bot struct {
		IDs []string `json:"ids"`
	}
	e.must(200, "GET", "/v1/internal/live-pools/questions", botAPISecret, nil, &bot)
	if len(bot.IDs) != len(pooled) {
		t.Fatalf("bot got %d", len(bot.IDs))
	}
}

func TestLivePicker(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()

	// No pool at all: general questions, as before.
	if got := liveIDs(t, e, 0, ""); len(e.column(`SELECT id FROM questions WHERE id = ANY($1) AND daily_eligible`, got)) != 0 {
		t.Fatalf("daily questions: %v", got)
	}

	full := e.newPool(s.editor.AccessToken, "Full")
	var fullIDs []string
	for _, lvl := range []string{"easy", "medium", "hard"} {
		fullIDs = append(fullIDs, e.categoryIDs("science", lvl, 4)...)
	}
	e.poolAdd(s.editor.AccessToken, full.ID, fullIDs...)
	short := e.newPool(s.editor.AccessToken, "Short")
	shortIDs := e.categoryIDs("football", "hard", 3)
	e.poolAdd(s.editor.AccessToken, short.ID, shortIDs...)

	// A pool that isn't active is only used when asked for.
	for range 10 {
		if n := within(liveIDs(t, e, 0, ""), append(fullIDs, shortIDs...)); n != 0 {
			t.Fatalf("%d pooled questions with no active pool", n)
		}
	}
	e.must(200, "POST", "/v1/admin/live-pools/"+itoa(full.ID)+"/activate", s.editor.AccessToken, map[string]any{}, nil)
	for range 20 {
		got := liveIDs(t, e, 0, "")
		if within(got, fullIDs) != 7 {
			t.Fatalf("the active pool has enough: %v", got)
		}
		levels := e.column(`SELECT count(*)::text FROM questions WHERE id = ANY($1) GROUP BY difficulty ORDER BY difficulty`, got)
		if len(levels) != 3 || levels[0] != "2" || levels[1] != "2" || levels[2] != "3" { // easy, hard, medium
			t.Fatalf("levels %v", levels)
		}
	}
	// A short pool is used whole and filled up with general questions, never with another pool's.
	for range 10 {
		got := liveIDs(t, e, short.ID, "")
		if within(got, shortIDs) != 3 || within(got, fullIDs) != 0 {
			t.Fatalf("short pool: %v", got)
		}
	}
	// A category topic stays in the category.
	for range 10 {
		got := liveIDs(t, e, 0, "science")
		if within(got, fullIDs) != 0 || len(e.column(`SELECT id FROM questions WHERE id = ANY($1) AND category_id = 'science'`, got)) != 7 {
			t.Fatalf("category: %v", got)
		}
	}
	// Retired and expired questions are skipped.
	if _, err := e.pool.Exec(context.Background(), `UPDATE questions SET status = 'retired' WHERE id = $1`, shortIDs[0]); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE questions SET expires_at = $2 WHERE id = $1`, shortIDs[1], e.now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	for range 10 {
		if got := liveIDs(t, e, short.ID, ""); within(got, shortIDs[:2]) != 0 || within(got, shortIDs[2:]) != 1 {
			t.Fatalf("retired or expired: %v", got)
		}
	}
}

// Questions written for a pool belong to it from the start: no other game ever has them, and a room gets them
// only once they are published.
func TestQuestionsWrittenForAPool(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.newPool(s.editor.AccessToken, "Event")
	const create = "/v1/admin/questions"
	body := func(over map[string]any) map[string]any {
		b := newQuestion()
		for k, v := range over {
			b[k] = v
		}
		return b
	}
	total := func() string { return e.column(`SELECT count(*)::text FROM questions`)[0] }
	before := total()

	// Refusals create nothing.
	e.must(404, "POST", create, s.editor.AccessToken, body(map[string]any{"livePool": 999}), nil)
	e.must(404, "POST", create, s.editor.AccessToken, body(map[string]any{"livePool": 0}), nil)
	var eb apiErr
	e.must(400, "POST", create, s.editor.AccessToken, body(map[string]any{"livePool": p.ID, "daily": true}), &eb)
	if eb.Error.Code != "daily_in_pool" || total() != before {
		t.Fatalf("%+v, %s questions, had %s", eb, total(), before)
	}

	var made qBody
	e.must(201, "POST", create, s.editor.AccessToken, body(map[string]any{"livePool": p.ID}), &made)
	pooled := func() lPool {
		var got lPool
		e.must(200, "GET", "/v1/admin/live-pools/"+itoa(p.ID), s.editor.AccessToken, nil, &got)
		return got
	}
	if got := pooled(); made.Status != "draft" || got.Questions != 1 || got.Usable != 0 {
		t.Fatalf("%+v %+v", made, got)
	}
	if within(liveIDs(t, e, p.ID, ""), []string{made.ID}) != 0 {
		t.Fatal("a room played a draft")
	}

	// A CSV: the pool is checked, a daily row is refused, and a good file goes in whole.
	const header = "category,difficulty,daily,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am\n"
	row := func(daily, text string) string { return "books,hard," + daily + "," + text + "," + text + ",A,ሀ,B,ለ,C,ሐ,D,መ,Fact.,እውነታ።\n" }
	path := "/v1/admin/questions/import?livePool="
	for _, bad := range []string{"999", "x", "-1"} {
		if status, _ := e.postCSV(path+bad, s.editor.AccessToken, header+row("no", "One")); status != 404 {
			t.Fatalf("pool %s: %d", bad, status)
		}
	}
	mixed := header + row("no", "One") + row("yes", "Two")
	for _, dry := range []string{"", "&dryRun=true"} {
		if _, rep := e.postCSV(path+itoa(p.ID)+dry, s.editor.AccessToken, mixed); rep.Rows != 2 || rep.Created != 0 || len(rep.Errors) != 1 || rep.Errors[0].Row != 3 {
			t.Fatalf("%q: %+v", dry, rep)
		}
	}
	if status, rep := e.postCSV(path+itoa(p.ID), s.editor.AccessToken, header+row("no", "One")+row("", "Two")); status != 200 || rep.Created != 2 {
		t.Fatalf("%d %+v", status, rep)
	}

	// Published, all three are the room's and nobody else's.
	ids := e.column(`SELECT question_id FROM live_pool_questions WHERE pool_id = $1`, p.ID)
	e.must(200, "POST", "/v1/admin/questions/bulk", s.admin.AccessToken, map[string]any{"ids": ids, "action": "publish"}, nil)
	if got := pooled(); got.Questions != 3 || got.Usable != 3 {
		t.Fatalf("%+v", got)
	}
	if got := liveIDs(t, e, p.ID, ""); within(got, ids) != 3 {
		t.Fatalf("%v, want all of %v", got, ids)
	}
	general, err := e.deps.Questions.PickIDs(context.Background(), "books", "mixed", 500)
	if err != nil || within(general, ids) != 0 {
		t.Fatalf("other games got them: %v", err)
	}
}

// An admin sets how many questions a game has, 7 until they do.
func TestQuestionsPerRoom(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	const settings = "/v1/admin/live-rooms/settings"
	type st struct{ Questions, MinQuestions, MaxQuestions, MaxPlayers int }
	var got st
	e.must(200, "GET", settings, s.editor.AccessToken, nil, &got)
	if got.Questions != 7 || got.MinQuestions != room.MinQuestions || got.MaxQuestions != room.MaxQuestions {
		t.Fatalf("%+v", got)
	}
	put := func(want int, body map[string]any) {
		t.Helper()
		body["creators"], body["maxPlayers"] = "admins", 20
		e.must(want, "PUT", settings, s.admin.AccessToken, body, &got)
	}
	put(400, map[string]any{"questions": room.MinQuestions - 1})
	put(400, map[string]any{"questions": room.MaxQuestions + 1})
	e.must(403, "PUT", settings, s.editor.AccessToken, map[string]any{"creators": "admins", "maxPlayers": 20, "questions": 10}, nil)

	open := func() (string, *rSocket) {
		t.Helper()
		var info rInfo
		e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{}, &info)
		return info.Code, e.joinRoom(info.Code, s.admin.AccessToken)
	}
	total := func(sock *rSocket, want int) {
		t.Helper()
		if m := sock.state("the lobby", phaseIs("lobby", -1)); m["total"] != float64(want) {
			t.Fatalf("total %v, want %d", m["total"], want)
		}
	}
	code, first := open()
	total(first, 7)
	put(200, map[string]any{"questions": 10})
	put(200, map[string]any{}) // a client that doesn't know the setting leaves it alone
	if got.Questions != 10 {
		t.Fatalf("%+v", got)
	}
	var opts struct{ Questions int }
	e.must(200, "GET", "/v1/rooms/options", s.admin.AccessToken, nil, &opts)
	if opts.Questions != 10 {
		t.Fatalf("%+v", opts)
	}
	_, second := open()
	total(second, 10)
	total(e.joinRoom(code, s.admin.AccessToken), 7) // the open room keeps its length

	list, err := e.deps.Questions.LiveQuestions(context.Background(), question.LiveTopic{}, 10)
	if err != nil {
		t.Fatal(err)
	}
	levels := map[string]int{}
	for _, q := range list {
		levels[q.Difficulty]++
	}
	if levels["easy"] != 3 || levels["medium"] != 4 || levels["hard"] != 3 {
		t.Fatalf("%v", levels)
	}
}

// --- rooms -----------------------------------------------------------------------------------

func TestWhoCanOpenRooms(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	const settings = "/v1/admin/live-rooms/settings"
	code := func(want int, tok string, body map[string]any, errCode string) {
		t.Helper()
		var eb apiErr
		e.must(want, "POST", "/v1/rooms", tok, body, &eb)
		if eb.Error.Code != errCode {
			t.Fatalf("%v: %+v, want %s", body, eb, errCode)
		}
	}
	var opts struct {
		CanCreate  bool `json:"canCreate"`
		CanChoose  bool `json:"canChoose"`
		MaxPlayers int  `json:"maxPlayers"`
		Pools      []struct{ Name string }
		Categories []struct{ ID string }
	}
	options := func(tok string) {
		t.Helper()
		opts.Pools, opts.Categories = nil, nil
		e.must(200, "GET", "/v1/rooms/options", tok, nil, &opts)
	}
	p := e.newPool(s.editor.AccessToken, "Secret name")

	// Out of the box only admins open rooms.
	code(403, s.player.AccessToken, map[string]any{}, "rooms_admin_only")
	code(403, s.editor.AccessToken, map[string]any{}, "rooms_admin_only")
	options(s.player.AccessToken)
	if opts.CanCreate || opts.CanChoose || len(opts.Pools) != 0 || len(opts.Categories) != 0 {
		t.Fatalf("player: %+v", opts)
	}
	options(s.admin.AccessToken)
	if !opts.CanCreate || !opts.CanChoose || opts.MaxPlayers != room.DefaultMaxPlayers || len(opts.Pools) != 1 || len(opts.Categories) == 0 {
		t.Fatalf("admin: %+v", opts)
	}

	// An admin's choices are checked.
	code(400, s.admin.AccessToken, map[string]any{"maxPlayers": 1}, "max_players_invalid")
	code(400, s.admin.AccessToken, map[string]any{"maxPlayers": room.DefaultMaxPlayers + 1}, "max_players_invalid")
	code(400, s.admin.AccessToken, map[string]any{"category": "no-such"}, "topic_invalid")
	code(400, s.admin.AccessToken, map[string]any{"poolId": 999}, "topic_invalid")
	code(400, s.admin.AccessToken, map[string]any{"poolId": p.ID, "category": "science"}, "topic_invalid")

	// Only admins change the settings.
	e.must(403, "GET", settings, s.player.AccessToken, nil, nil)
	e.must(200, "GET", settings, s.editor.AccessToken, nil, nil)
	e.must(403, "PUT", settings, s.editor.AccessToken, map[string]any{"creators": "everyone", "maxPlayers": 20}, nil)
	e.must(400, "PUT", settings, s.admin.AccessToken, map[string]any{"creators": "nobody", "maxPlayers": 20}, nil)
	e.must(400, "PUT", settings, s.admin.AccessToken, map[string]any{"creators": "everyone", "maxPlayers": 1}, nil)
	e.must(400, "PUT", settings, s.admin.AccessToken, map[string]any{"creators": "everyone", "maxPlayers": room.MaxPlayers + 1}, nil)

	var open rInfo
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{"maxPlayers": 5, "category": "science"}, &open)
	e.must(200, "PUT", settings, s.admin.AccessToken, map[string]any{"creators": "everyone", "maxPlayers": 3}, nil)

	// Opened to everyone, players get the set size and the active pool, and choose neither.
	options(s.player.AccessToken)
	if !opts.CanCreate || opts.CanChoose || opts.MaxPlayers != 3 || len(opts.Pools) != 0 {
		t.Fatalf("player, opened: %+v", opts)
	}
	var mine rInfo
	e.must(201, "POST", "/v1/rooms", s.player.AccessToken, map[string]any{}, &mine)
	if mine.MaxPlayers != 3 {
		t.Fatalf("%+v", mine)
	}
	code(403, s.player.AccessToken, map[string]any{"maxPlayers": 2}, "forbidden")
	code(403, s.player.AccessToken, map[string]any{"category": "science"}, "forbidden")
	code(400, s.admin.AccessToken, map[string]any{"maxPlayers": 4}, "max_players_invalid")

	// The room opened before the change keeps its size: five fit and a sixth doesn't.
	sockets := []*rSocket{e.joinRoom(open.Code, s.admin.AccessToken)}
	for i := int64(0); i < 4; i++ {
		g := e.refUser(7600+i, "Guest")
		sock := e.joinRoom(open.Code, g.tok())
		sock.state("the lobby", phaseIs("lobby", -1))
		sockets = append(sockets, sock)
	}
	sixth := e.refUser(7610, "Late")
	var eb apiErr
	e.must(409, "GET", "/v1/rooms/"+open.Code, sixth.tok(), nil, &eb)
	if eb.Error.Code != "full" {
		t.Fatalf("%+v", eb)
	}
	late := e.joinRoom(open.Code, sixth.tok())
	if m := late.until("full", func(m map[string]any) bool { return m["type"] == "error" }); m["code"] != "room_full" {
		t.Fatalf("%v", m)
	}
}

// What a room plays is fixed when it opens, and the phones are sent the content.
func TestRoomKeepsItsQuestions(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.newPool(s.editor.AccessToken, "Event")
	other := e.newPool(s.editor.AccessToken, "Other")

	var made qBody
	body := newQuestion()
	e.must(201, "POST", "/v1/admin/questions", s.editor.AccessToken, body, &made)
	e.must(200, "POST", "/v1/admin/questions/bulk", s.admin.AccessToken, map[string]any{"ids": []string{made.ID}, "action": "publish"}, nil)
	e.poolAdd(s.editor.AccessToken, p.ID, made.ID)
	e.poolAdd(s.editor.AccessToken, other.ID, e.categoryIDs("science", "", 7)...)
	e.must(200, "POST", "/v1/admin/live-pools/"+itoa(p.ID)+"/activate", s.editor.AccessToken, map[string]any{}, nil)

	var info rInfo
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{}, &info)

	// Now change the question and switch pools.
	e.must(200, "PATCH", "/v1/admin/questions/"+made.ID, s.admin.AccessToken,
		map[string]any{"text": map[string]string{"en": "Changed?", "am": "ተቀይሯል?"}}, nil)
	e.must(200, "POST", "/v1/admin/live-pools/"+itoa(other.ID)+"/activate", s.editor.AccessToken, map[string]any{}, nil)

	guest := e.refUser(7701, "Mulu")
	hs, gs := e.joinRoom(info.Code, s.admin.AccessToken), e.joinRoom(info.Code, guest.tok())
	gs.state("the lobby", phaseIs("lobby", -1))
	hs.state("two players", func(m map[string]any) bool { return len(m["players"].([]any)) == 2 })
	hs.send(map[string]any{"type": "start"})
	found := false
	for q := 0; q < 7; q++ {
		st := gs.state("a question", phaseIs("question", q))
		qu := st["question"].(map[string]any)
		if len(qu["choices"].([]any)) != 4 || qu["category"] == "" || qu["difficulty"] == "" || qu["fact"] == nil {
			t.Fatalf("content: %v", qu)
		}
		if qu["id"] == made.ID {
			found = true
			if en := qu["text"].(map[string]any)["en"]; en == "Changed?" || en == "" {
				t.Fatalf("the open room changed: %v", en)
			}
		}
		for _, sock := range []*rSocket{gs, hs} {
			sock.send(map[string]any{"type": "answer", "index": q, "pick": 0, "clientMs": 500})
		}
		gs.state("the reveal", phaseIs("reveal", q))
		e.advance(8 * time.Second)
		e.tickRooms()
	}
	if !found {
		t.Fatal("the pool's question was not played")
	}
}

// The host is told which pool the room plays, the others are not.
func TestRoomTopicInSnapshots(t *testing.T) {
	e := newEnv(t)
	e.seed()
	s := e.liveStaff()
	p := e.newPool(s.editor.AccessToken, "Event")
	var info rInfo
	e.must(201, "POST", "/v1/rooms", s.admin.AccessToken, map[string]any{"poolId": p.ID}, &info)
	hs := e.joinRoom(info.Code, s.admin.AccessToken)
	host := hs.state("the lobby", phaseIs("lobby", -1))
	if topic, _ := host["topic"].(map[string]any); topic == nil || int64(topic["poolId"].(float64)) != p.ID {
		t.Fatalf("host: %v", host["topic"])
	}
	guest := e.refUser(7801, "Mulu")
	gs := e.joinRoom(info.Code, guest.tok())
	if m := gs.state("the lobby", phaseIs("lobby", -1)); m["topic"] != nil {
		t.Fatalf("guest: %v", m["topic"])
	}
}
