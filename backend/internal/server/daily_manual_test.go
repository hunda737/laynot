package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"laynot/backend/internal/question"
)

const today = "2026-11-26" // the env's clock day

type candidateList struct {
	Questions []struct {
		ID          string `json:"id"`
		Difficulty  string `json:"difficulty"`
		Category    string `json:"category"`
		Released    bool   `json:"released"`
		PlayersSeen int    `json:"playersSeen"`
	} `json:"questions"`
	Total   int            `json:"total"`
	Page    int            `json:"page"`
	Counts  map[string]int `json:"counts"`
	Pending int            `json:"pending"`
}

func put(e *env, tok, day string, ids []string, want int, out any) {
	e.t.Helper()
	e.must(want, "PUT", "/v1/admin/daily/"+day, tok, map[string]any{"questionIds": ids}, out)
}

// --- nothing is pre-made -------------------------------------------------------------------------

func TestDailyStartsEmptyAndIsUnavailableUntilAnEditorApprovesIt(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3001)
	p := e.telegramLogin(3002, "player")

	// A fresh week is seven empty days: nothing is built for the editor.
	var list struct {
		Days []scheduleDay `json:"days"`
	}
	e.must(200, "GET", "/v1/admin/daily", ed, nil, &list)
	if len(list.Days) != question.ScheduleDays || question.ScheduleDays != 7 {
		t.Fatalf("%d days, want a week", len(list.Days))
	}
	for i, d := range list.Days {
		if d.Status != "empty" || d.Count != 0 || d.Target != 10 || d.Playable || d.Frozen {
			t.Fatalf("day %d: %+v", i, d)
		}
	}
	if list.Days[0].Day != today || list.Days[6].Day != "2026-12-02" {
		t.Fatalf("the week runs %s to %s", list.Days[0].Day, list.Days[6].Day)
	}

	// Players are told it isn't ready. Nothing fills it in for them.
	var st struct {
		Status string `json:"status"`
		Total  int    `json:"total"`
	}
	e.must(200, "GET", "/v1/daily", p.AccessToken, nil, &st)
	if st.Status != "unavailable" || st.Total != 0 {
		t.Fatalf("state: %+v", st)
	}
	var eb errBody
	e.must(409, "POST", "/v1/daily/next", p.AccessToken, nil, &eb)
	if eb.Error.Code != "daily_unavailable" {
		t.Fatalf("next: %+v", eb)
	}

	// Three picked: a draft, not playable, and it can't be approved yet.
	ids := e.mixIDs(t, ed, today, 10)
	var v dayView
	put(e, ed, today, ids[:3], 200, &v)
	if v.Status != "draft" || len(v.Items) != 3 || !v.has("size") {
		t.Fatalf("a partial day: %+v", v)
	}
	e.must(400, "POST", "/v1/admin/daily/"+today+"/approve", ed, nil, &eb)
	if eb.Error.Code != "daily_incomplete" {
		t.Fatalf("approve: %+v", eb)
	}
	e.must(409, "POST", "/v1/daily/next", p.AccessToken, nil, nil)

	// All ten but not yet reviewed: still not playable.
	put(e, ed, today, ids, 200, &v)
	if v.Status != "draft" || len(v.Items) != 10 {
		t.Fatalf("a full draft: %+v", v)
	}
	e.must(409, "POST", "/v1/daily/next", p.AccessToken, nil, nil)

	// Approving is the review that opens the day.
	e.must(200, "POST", "/v1/admin/daily/"+today+"/approve", ed, nil, &v)
	if v.Status != "approved" || v.ApprovedBy == nil {
		t.Fatalf("approved: %+v", v)
	}
	e.must(200, "GET", "/v1/daily", p.AccessToken, nil, &st)
	if st.Status != "not_started" || st.Total != 10 {
		t.Fatalf("state after approval: %+v", st)
	}
	var n nextRes
	e.must(200, "POST", "/v1/daily/next", p.AccessToken, nil, &n)
	if n.Question == nil || n.Question.QuestionID != ids[0] {
		t.Fatalf("the first question should be the editor's first pick %s: %+v", ids[0], n.Question)
	}
}

// --- picking by hand -----------------------------------------------------------------------------

func TestDailyEditorPicksReordersAndClearsADay(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3010)
	const d1, d2 = "2026-11-28", "2026-11-29"
	ids := e.mixIDs(t, ed, d1, 10)

	var v dayView
	put(e, ed, d1, ids, 200, &v)
	if fmt.Sprint(v.ids()) != fmt.Sprint(ids) || v.Status != "draft" {
		t.Fatalf("saved: %+v", v)
	}

	// The order is the editor's: reversed in, reversed out.
	rev := make([]string, len(ids))
	for i, id := range ids {
		rev[len(ids)-1-i] = id
	}
	put(e, ed, d1, rev, 200, &v)
	if fmt.Sprint(v.ids()) != fmt.Sprint(rev) {
		t.Fatalf("order: %v", v.ids())
	}

	// What can't go in a day.
	var c candidateList
	e.must(200, "GET", "/v1/admin/daily/"+d1+"/candidates", ed, nil, &c)
	extra := c.Questions[0].ID
	put(e, ed, d1, append(append([]string{}, ids...), extra), 400, nil) // more than ten
	put(e, ed, d1, []string{ids[0], ids[0]}, 400, nil)                  // the same question twice
	put(e, ed, d2, []string{ids[0]}, 409, nil)                          // already on the 28th
	put(e, ed, d1, []string{"does-not-exist"}, 400, nil)                //
	var notDaily string
	if err := e.pool.QueryRow(context.Background(), `SELECT id FROM questions WHERE NOT daily_eligible AND status = 'published' LIMIT 1`).Scan(&notDaily); err != nil {
		t.Fatal(err)
	}
	put(e, ed, d1, []string{notDaily}, 400, nil) // a category question
	put(e, ed, "not-a-day", ids[:1], 400, nil)

	// An approved day that is edited goes back to draft and must be approved again.
	e.must(200, "POST", "/v1/admin/daily/"+d1+"/approve", ed, nil, &v)
	if v.Status != "approved" {
		t.Fatalf("status %s", v.Status)
	}
	put(e, ed, d1, rev[:9], 200, &v)
	if v.Status != "draft" || v.ApprovedBy != nil {
		t.Fatalf("after editing an approved day: %+v", v)
	}
	var eb errBody
	e.must(400, "POST", "/v1/admin/daily/"+d1+"/approve", ed, nil, &eb)
	if eb.Error.Code != "daily_incomplete" {
		t.Fatalf("approve: %+v", eb)
	}

	// Clearing a day returns it to empty.
	put(e, ed, d1, []string{}, 200, &v)
	if v.Status != "empty" || len(v.Items) != 0 {
		t.Fatalf("cleared: %+v", v)
	}
	// ...and its questions can be picked for another day.
	put(e, ed, d2, ids[:2], 200, nil)

	// A question that was retired after it was approved can't be approved again.
	e.approvedDay(t, ed, "2026-11-30")
	var third dayView
	e.must(200, "GET", "/v1/admin/daily/2026-11-30", ed, nil, &third)
	if _, err := e.pool.Exec(context.Background(), `UPDATE questions SET status = 'retired' WHERE id = $1`, third.ids()[0]); err != nil {
		t.Fatal(err)
	}
	e.must(200, "GET", "/v1/admin/daily/2026-11-30", ed, nil, &third)
	if !third.has("retired") {
		t.Fatalf("a retired question should be flagged: %+v", third.Warnings)
	}

	// Only editors.
	player := e.telegramLogin(3011, "player")
	e.must(403, "PUT", "/v1/admin/daily/"+d1, player.AccessToken, map[string]any{"questionIds": ids[:1]}, nil)
	e.must(403, "POST", "/v1/admin/daily/"+d1+"/approve", player.AccessToken, nil, nil)
	e.must(403, "POST", "/v1/admin/daily/"+d1+"/autofill", player.AccessToken, nil, nil)
}

func TestDailyPlayedDayCannotBeChanged(t *testing.T) {
	e := newEnv(t)
	e.openToday(t)
	ed := e.editor(t, 9001)
	p := e.telegramLogin(3020, "player")
	var day dayView
	e.must(200, "GET", "/v1/admin/daily/"+today, ed, nil, &day)
	e.must(200, "POST", "/v1/daily/next", p.AccessToken, nil, nil)

	put(e, ed, today, day.ids()[:2], 409, nil)
	put(e, ed, today, []string{}, 409, nil)
	e.must(409, "POST", "/v1/admin/daily/"+today+"/autofill", ed, nil, nil)
	e.must(200, "GET", "/v1/admin/daily/"+today, ed, nil, &day)
	if !day.Frozen || day.Attempts != 1 {
		t.Fatalf("day: %+v", day)
	}
}

// --- the picker ----------------------------------------------------------------------------------

func TestDailyPickerSearchPagingCountsAndBadges(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3030)
	ctx := context.Background()

	var c candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates", ed, nil, &c)
	// The seed bank reserves 160 questions: 56 easy, 59 medium and 45 hard.
	if c.Total != 160 || len(c.Questions) != 30 || c.Page != 1 || c.Counts["easy"] != 56 || c.Counts["medium"] != 59 || c.Counts["hard"] != 45 || c.Pending != 0 {
		t.Fatalf("picker: total %d, %d shown, counts %v, pending %d", c.Total, len(c.Questions), c.Counts, c.Pending)
	}
	var p2 candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?page=6", ed, nil, &p2)
	if p2.Page != 6 || len(p2.Questions) != 10 {
		t.Fatalf("the last page: %d questions on page %d", len(p2.Questions), p2.Page)
	}

	// Filters and search narrow the list; the level counts stay what is available.
	var hard candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?level=hard", ed, nil, &hard)
	if hard.Total != 45 || hard.Counts["easy"] != 56 {
		t.Fatalf("hard: total %d, counts %v", hard.Total, hard.Counts)
	}
	for _, q := range hard.Questions {
		if q.Difficulty != "hard" {
			t.Fatalf("%s is %s", q.ID, q.Difficulty)
		}
	}
	target := p2.Questions[5].ID // late in the order, so none of the picks below can be it
	var one candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?q="+target, ed, nil, &one)
	if one.Total != 1 || one.Questions[0].ID != target {
		t.Fatalf("search by id: %+v", one)
	}
	var general candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?category=general&level=easy", ed, nil, &general)
	if general.Total != 30 {
		t.Fatalf("general easy: %d", general.Total)
	}

	// Questions already in a day are not offered for another, nor for the same one.
	ids := e.mixIDs(t, ed, "2026-11-28", 10)
	put(e, ed, "2026-11-28", ids, 200, nil)
	var other, same candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?level=easy", ed, nil, &other)
	e.must(200, "GET", "/v1/admin/daily/2026-11-28/candidates?level=easy", ed, nil, &same)
	if other.Total != 52 || same.Total != 52 { // 56 easy, minus the 4 picked
		t.Fatalf("easy left: %d for another day, %d for the same day", other.Total, same.Total)
	}

	// One more waiting for review: reserved for daily, not yet published, so it can't be picked.
	draft := newQuestion()
	draft["daily"] = true
	var created struct {
		ID string `json:"id"`
	}
	e.must(201, "POST", "/v1/admin/questions", ed, draft, &created)
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates", ed, nil, &c)
	if c.Pending != 1 || c.Total != 160-10 {
		t.Fatalf("pending %d, total %d", c.Pending, c.Total)
	}

	// A question that has been in category play since its last daily day says so, and how many met it.
	released := one.Questions[0].ID
	if _, err := e.pool.Exec(ctx, `UPDATE questions SET last_daily_day = '2026-09-01' WHERE id = $1`, released); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO player_seen (user_id, seen_key, question_id, last_correct, source)
		SELECT id, $1, $1, true, 'topic' FROM users`, released); err != nil {
		t.Fatal(err)
	}
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?q="+released, ed, nil, &one)
	if !one.Questions[0].Released || one.Questions[0].PlayersSeen < 1 {
		t.Fatalf("released badge: %+v", one.Questions[0])
	}
	// Picking it carries a warning on the day.
	var v dayView
	put(e, ed, today, []string{released}, 200, &v)
	if !v.has("released") {
		t.Fatalf("warnings: %+v", v.Warnings)
	}
}

// --- the setting ---------------------------------------------------------------------------------

func TestDailySettingChangesTheSizeOfADay(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3040) // an admin
	editorOnly := e.telegramLogin(3041, "editor")
	e.promote(editorOnly.User.ID, "editor")

	var st struct {
		DailyCount    int `json:"dailyCount"`
		MinDailyCount int `json:"minDailyCount"`
		MaxDailyCount int `json:"maxDailyCount"`
	}
	e.must(200, "GET", "/v1/admin/settings", editorOnly.AccessToken, nil, &st)
	if st.DailyCount != 10 || st.MinDailyCount != 1 || st.MaxDailyCount != 20 {
		t.Fatalf("defaults: %+v", st)
	}

	// Only an admin changes it, within bounds.
	e.must(403, "PUT", "/v1/admin/settings", editorOnly.AccessToken, map[string]int{"dailyCount": 8}, nil)
	e.must(400, "PUT", "/v1/admin/settings", ed, map[string]int{"dailyCount": 0}, nil)
	e.must(400, "PUT", "/v1/admin/settings", ed, map[string]int{"dailyCount": 21}, nil)
	e.must(200, "PUT", "/v1/admin/settings", ed, map[string]int{"dailyCount": 8}, &st)
	if st.DailyCount != 8 {
		t.Fatalf("after the change: %+v", st)
	}

	// A day now needs eight, with the mix scaled to match.
	var list struct {
		Days []scheduleDay `json:"days"`
	}
	e.must(200, "GET", "/v1/admin/daily", ed, nil, &list)
	if list.Days[0].Target != 8 {
		t.Fatalf("target %d", list.Days[0].Target)
	}
	ids := e.mixIDs(t, ed, "2026-11-28", 8)
	if len(ids) != 8 {
		t.Fatalf("the mix for 8 has %d questions", len(ids))
	}
	put(e, ed, "2026-11-28", e.mixIDs(t, ed, "2026-11-28", 10), 400, nil) // ten is now too many
	var v dayView
	put(e, ed, "2026-11-28", ids[:7], 200, &v)
	var eb errBody
	e.must(400, "POST", "/v1/admin/daily/2026-11-28/approve", ed, nil, &eb)
	if eb.Error.Code != "daily_incomplete" {
		t.Fatalf("seven of eight: %+v", eb)
	}
	put(e, ed, "2026-11-28", ids, 200, &v)
	if len(v.Mix) != 3 || v.Mix[0].Count != 3 || v.Mix[1].Count != 3 || v.Mix[2].Count != 2 || v.Target != 8 {
		t.Fatalf("mix for 8: %+v", v.Mix)
	}
	e.must(200, "POST", "/v1/admin/daily/2026-11-28/approve", ed, nil, &v)
	if v.Status != "approved" || len(v.Items) != 8 || v.has("size") || v.has("mix") {
		t.Fatalf("an eight-question day: %+v", v)
	}
}

func TestDailyApprovedDayKeepsItsSizeWhenTheSettingChanges(t *testing.T) {
	e := newEnv(t)
	e.openToday(t) // ten questions, approved
	admin := e.editor(t, 9001)
	p := e.telegramLogin(3050, "player")

	e.must(200, "PUT", "/v1/admin/settings", admin, map[string]int{"dailyCount": 8}, nil)

	var day dayView
	e.must(200, "GET", "/v1/admin/daily/"+today, admin, nil, &day)
	if day.Status != "approved" || len(day.Items) != 10 || day.Target != 8 || !day.has("size") {
		t.Fatalf("the day should stay approved with a size warning: %+v", day)
	}
	var st struct {
		Status string `json:"status"`
		Total  int    `json:"total"`
	}
	e.must(200, "GET", "/v1/daily", p.AccessToken, nil, &st)
	if st.Status != "not_started" || st.Total != 10 {
		t.Fatalf("players still get the ten that were approved: %+v", st)
	}
	_, answers := e.playDaily(p.AccessToken, bank(t), fast)
	if len(answers) != 10 || !answers[9].Finished {
		t.Fatalf("played %d answers", len(answers))
	}
}

// --- auto-fill, only on request ------------------------------------------------------------------

func TestDailyAutofillKeepsPicksAndStillNeedsApproval(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3060)
	p := e.telegramLogin(3061, "player")

	// Nothing fills itself in.
	var v dayView
	e.must(200, "GET", "/v1/admin/daily/"+today, ed, nil, &v)
	if v.Status != "empty" {
		t.Fatalf("status %s", v.Status)
	}

	// The editor picks three and asks for the rest.
	var hard, easy candidateList
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?level=hard", ed, nil, &hard)
	e.must(200, "GET", "/v1/admin/daily/"+today+"/candidates?level=easy", ed, nil, &easy)
	picks := []string{hard.Questions[0].ID, hard.Questions[1].ID, easy.Questions[0].ID}
	put(e, ed, today, picks, 200, nil)
	e.must(200, "POST", "/v1/admin/daily/"+today+"/autofill", ed, nil, &v)
	if v.Status != "draft" || len(v.Items) != 10 {
		t.Fatalf("auto-filled: %d questions, status %s", len(v.Items), v.Status)
	}
	got := map[string]bool{}
	levels := map[string]int{}
	for _, it := range v.Items {
		got[it.Question.ID] = true
		levels[it.Level]++
	}
	for _, id := range picks {
		if !got[id] {
			t.Fatalf("the editor's pick %s was dropped", id)
		}
	}
	if levels["easy"] != 4 || levels["medium"] != 4 || levels["hard"] != 2 {
		t.Fatalf("mix %v", levels)
	}
	// It is only a draft: players still can't play it until it is approved.
	e.must(409, "POST", "/v1/daily/next", p.AccessToken, nil, nil)
	e.must(200, "POST", "/v1/admin/daily/"+today+"/approve", ed, nil, &v)
	e.must(200, "POST", "/v1/daily/next", p.AccessToken, nil, nil)

	// A healthy day has no warnings. They must go out as [], never null: the portal reads data.warnings.length.
	var raw json.RawMessage
	e.must(200, "GET", "/v1/admin/daily/"+today, ed, nil, &raw)
	if bytes.Contains(raw, []byte(`"warnings":null`)) {
		t.Fatalf("a day with no warnings was sent with \"warnings\": null: %s", raw)
	}

	// An approved day is not touched.
	e.must(409, "POST", "/v1/admin/daily/"+today+"/autofill", ed, nil, nil)
	e.must(409, "POST", "/v1/admin/daily/2026-11-25/autofill", ed, nil, nil) // yesterday
}

func TestDailyAutofillWeekFillsOpenDaysOnlyAndUsesEachQuestionOnce(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3070)
	ctx := context.Background()

	// One day is already approved by hand; the week fill must leave it alone.
	mine := e.approvedDay(t, ed, "2026-11-28")

	var list struct {
		Days []scheduleDay `json:"days"`
	}
	e.must(200, "POST", "/v1/admin/daily/autofill", ed, nil, &list)
	if len(list.Days) != 7 {
		t.Fatalf("%d days", len(list.Days))
	}
	for _, d := range list.Days {
		want := "draft"
		if d.Day == "2026-11-28" {
			want = "approved"
		}
		if d.Status != want || d.Count != 10 {
			t.Fatalf("%s: %+v", d.Day, d)
		}
	}
	var kept dayView
	e.must(200, "GET", "/v1/admin/daily/2026-11-28", ed, nil, &kept)
	if fmt.Sprint(kept.ids()) != fmt.Sprint(mine) {
		t.Fatal("the week fill changed an approved day")
	}
	// No question is in two days.
	var total, distinct int
	if err := e.pool.QueryRow(ctx, `SELECT count(*), count(DISTINCT i->>'questionId') FROM daily_sets, jsonb_array_elements(items) i`).
		Scan(&total, &distinct); err != nil {
		t.Fatal(err)
	}
	if total != 70 || distinct != 70 {
		t.Fatalf("%d slots, %d distinct questions", total, distinct)
	}

	// Run again: nothing more to add, nothing changes.
	e.must(200, "POST", "/v1/admin/daily/autofill", ed, nil, &list)
	var again int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM daily_sets`).Scan(&again); err != nil || again != 7 {
		t.Fatalf("%d sets after a second run (err %v)", again, err)
	}
}

func TestDailyAutofillWeekFollowsTheSetting(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3080)
	e.must(200, "PUT", "/v1/admin/settings", ed, map[string]int{"dailyCount": 6}, nil)

	var list struct {
		Days []scheduleDay `json:"days"`
	}
	e.must(200, "POST", "/v1/admin/daily/autofill", ed, map[string]string{"from": "2026-11-27", "to": "2026-11-29"}, &list)
	if len(list.Days) != 3 {
		t.Fatalf("%d days", len(list.Days))
	}
	for _, d := range list.Days {
		if d.Count != 6 || d.Target != 6 {
			t.Fatalf("%s: %+v", d.Day, d)
		}
	}
	var v dayView
	e.must(200, "GET", "/v1/admin/daily/2026-11-27", ed, nil, &v)
	counts := map[string]int{}
	for _, it := range v.Items {
		counts[it.Level]++
	}
	if counts["easy"] != 2 || counts["medium"] != 3 || counts["hard"] != 1 { // the mix for 6
		t.Fatalf("mix %v", counts)
	}
	e.must(400, "POST", "/v1/admin/daily/autofill", ed, map[string]string{"from": "2026-12-30", "to": "2026-11-01"}, nil)
}

// --- the daily pool stays out of category play ---------------------------------------------------

func TestPracticeAndListRespectTheDailyReserve(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3090)
	p := e.telegramLogin(3091, "player")
	b := bank(t)
	ctx := context.Background()

	type practice struct {
		Questions []struct {
			ID string `json:"id"`
		} `json:"questions"`
	}
	// General is reserved for the Daily Challenge: practice has nothing from it.
	var got practice
	e.must(200, "GET", "/v1/practice?category=general&n=20", p.AccessToken, nil, &got)
	if len(got.Questions) != 0 {
		t.Fatalf("practice served %d reserved questions", len(got.Questions))
	}
	// Elsewhere it never serves a reserved one.
	e.must(200, "GET", "/v1/practice?category=science&n=20", p.AccessToken, nil, &got)
	if len(got.Questions) == 0 {
		t.Fatal("science has category questions")
	}
	for _, q := range got.Questions {
		if b[q.ID].Daily {
			t.Fatalf("practice served %s, which is reserved for the Daily Challenge", q.ID)
		}
	}
	// Once released (30 days after their last daily day) they join in.
	rows, err := e.pool.Query(ctx, `UPDATE questions SET last_daily_day = '2026-09-01'
		WHERE id IN (SELECT id FROM questions WHERE category_id = 'general' ORDER BY ord LIMIT 5) RETURNING id`)
	if err != nil {
		t.Fatal(err)
	}
	released := map[string]bool{}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		released[id] = true
	}
	rows.Close()
	e.must(200, "GET", "/v1/practice?category=general&n=20", p.AccessToken, nil, &got)
	if len(got.Questions) != 5 {
		t.Fatalf("practice served %d, want the 5 released", len(got.Questions))
	}
	for _, q := range got.Questions {
		if !released[q.ID] {
			t.Fatalf("%s is not released", q.ID)
		}
	}
	// ...but not while an editor has one scheduled for an upcoming day.
	var scheduled string
	for id := range released {
		scheduled = id
	}
	put(e, ed, "2026-11-28", []string{scheduled}, 200, nil)
	e.must(200, "GET", "/v1/practice?category=general&n=20", p.AccessToken, nil, &got)
	if len(got.Questions) != 4 {
		t.Fatalf("practice served %d, want 4 once one is scheduled", len(got.Questions))
	}

	// The question list can show the reserve on its own.
	var list struct {
		Total int `json:"total"`
	}
	e.must(200, "GET", "/v1/admin/questions?daily=true", ed, nil, &list)
	if list.Total != 160 {
		t.Fatalf("daily=true: %d", list.Total)
	}
	e.must(200, "GET", "/v1/admin/questions?daily=false", ed, nil, &list)
	if list.Total != 1057 {
		t.Fatalf("daily=false: %d", list.Total)
	}
	e.must(200, "GET", "/v1/admin/questions?daily=false&category=general", ed, nil, &list)
	if list.Total != 0 {
		t.Fatalf("daily=false in general: %d", list.Total)
	}
	e.must(200, "GET", "/v1/admin/questions?daily=whatever", ed, nil, &list)
	if list.Total != 1217 {
		t.Fatalf("an unknown filter should mean all: %d", list.Total)
	}
}

// The setting can be lowered after a day was filled. That day is then over target, and the editor has to be
// able to trim it one question at a time, though never to add to it.
func TestDailyDayOverTheNewTargetCanBeTrimmedButNotGrown(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3100)
	const day = "2026-11-28"
	ids := e.mixIDs(t, ed, day, 10)
	put(e, ed, day, ids, 200, nil)
	e.must(200, "PUT", "/v1/admin/settings", ed, map[string]int{"dailyCount": 8}, nil)

	var more candidateList
	e.must(200, "GET", "/v1/admin/daily/"+day+"/candidates", ed, nil, &more)
	put(e, ed, day, append(append([]string{}, ids...), more.Questions[0].ID), 400, nil) // can't grow
	var eb errBody
	e.must(400, "POST", "/v1/admin/daily/"+day+"/approve", ed, nil, &eb)
	if eb.Error.Code != "daily_incomplete" {
		t.Fatalf("approve with 10 of 8: %+v", eb)
	}

	var v dayView
	put(e, ed, day, ids[:9], 200, &v) // one off
	if len(v.Items) != 9 {
		t.Fatalf("%d items", len(v.Items))
	}
	put(e, ed, day, ids[:8], 200, &v) // down to the target
	e.must(200, "POST", "/v1/admin/daily/"+day+"/approve", ed, nil, &v)
	if v.Status != "approved" || len(v.Items) != 8 {
		t.Fatalf("trimmed and approved: %+v", v)
	}
	// Once at the target it can't grow back past it.
	put(e, ed, day, append(append([]string{}, ids[:8]...), ids[8]), 400, nil)
}
