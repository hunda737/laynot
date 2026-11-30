package server

import (
	"context"
	"fmt"
	"testing"
	"time"

	"laynot/backend/internal/question"
)

// --- helpers -------------------------------------------------------------------------------------

type dayView struct {
	Day      string `json:"day"`
	Status   string `json:"status"`
	Frozen   bool   `json:"frozen"`
	Attempts int    `json:"attempts"`
	Target   int    `json:"target"`
	Mix      []struct {
		Level string `json:"level"`
		Count int    `json:"count"`
	} `json:"mix"`
	ApprovedBy *int64 `json:"approvedBy"`
	Warnings   []struct {
		Code     string `json:"code"`
		Message  string `json:"message"`
		Question string `json:"question"`
	} `json:"warnings"`
	Items []struct {
		Level    string `json:"level"`
		Question struct {
			ID       string `json:"id"`
			Category string `json:"category"`
		} `json:"question"`
	} `json:"items"`
}

func (d dayView) ids() []string {
	out := make([]string, len(d.Items))
	for i, it := range d.Items {
		out[i] = it.Question.ID
	}
	return out
}

func (d dayView) has(code string) bool {
	for _, w := range d.Warnings {
		if w.Code == code {
			return true
		}
	}
	return false
}

type scheduleDay struct {
	Day      string `json:"day"`
	Status   string `json:"status"`
	Playable bool   `json:"playable"`
	Target   int    `json:"target"`
	Count    int    `json:"count"`
	Frozen   bool   `json:"frozen"`
	Attempts int    `json:"attempts"`
}

// rightPick is the display position of the correct choice in a served daily question.
func rightPick(b map[string]bankQ, q *served) int {
	correct := b[q.QuestionID].Choices[0].En
	for k, c := range q.Choices {
		if c.En == correct {
			return k
		}
	}
	panic("correct choice not shown")
}

type move struct {
	right  bool
	wait   time.Duration // how long after the question was served the answer arrives
	client *int          // what the phone reports, if anything
	skip   bool          // let the time run out instead of answering
}

// playDaily plays today's whole challenge. decide says how each question is answered.
func (e *env) playDaily(tok string, b map[string]bankQ, decide func(i int, q *served) move) (qs []*served, answers []answerRes) {
	e.t.Helper()
	for i := 0; i < question.DefaultDailyCount; i++ {
		var n nextRes
		e.must(200, "POST", "/v1/daily/next", tok, nil, &n)
		if n.Question == nil || n.Question.Idx != i {
			e.t.Fatalf("question %d: got %+v", i, n.Question)
		}
		qs = append(qs, n.Question)
		m := decide(i, n.Question)
		e.advance(m.wait)
		pick := rightPick(b, n.Question)
		if !m.right {
			pick = (pick + 1) % 4
		}
		body := map[string]any{"idx": i, "pick": pick}
		if m.skip {
			body["pick"] = nil
		}
		if m.client != nil {
			body["clientMs"] = *m.client
		}
		var a answerRes
		e.must(200, "POST", "/v1/daily/answer", tok, body, &a)
		answers = append(answers, a)
	}
	return qs, answers
}

func fast(i int, q *served) move { return move{right: true, wait: 3 * time.Second} }

func (e *env) editor(t *testing.T, tgID int64) string {
	s := e.telegramLogin(tgID, "editor")
	e.promote(s.User.ID, "admin")
	return s.AccessToken
}

// mixIDs picks a day's questions the way an editor would, from what the picker offers: the right number
// at each level for a set of target questions.
func (e *env) mixIDs(t *testing.T, tok, day string, target int) []string {
	t.Helper()
	var ids []string
	for _, m := range question.DailyMixFor(target) {
		var c struct {
			Questions []struct {
				ID string `json:"id"`
			} `json:"questions"`
		}
		e.must(200, "GET", fmt.Sprintf("/v1/admin/daily/%s/candidates?level=%s", day, m.Level), tok, nil, &c)
		if len(c.Questions) < m.Count {
			t.Fatalf("only %d %s questions to pick from, need %d", len(c.Questions), m.Level, m.Count)
		}
		for _, q := range c.Questions[:m.Count] {
			ids = append(ids, q.ID)
		}
	}
	return ids
}

// approvedDay fills a day by hand, with the default number of questions, and approves it.
func (e *env) approvedDay(t *testing.T, tok, day string) []string {
	t.Helper()
	ids := e.mixIDs(t, tok, day, question.DefaultDailyCount)
	e.must(200, "PUT", "/v1/admin/daily/"+day, tok, map[string]any{"questionIds": ids}, nil)
	e.must(200, "POST", "/v1/admin/daily/"+day+"/approve", tok, nil, nil)
	return ids
}

// openToday seeds the bank and has an editor pick and approve today's Daily Challenge, so players can play.
func (e *env) openToday(t *testing.T) {
	t.Helper()
	e.seed()
	e.approvedDay(t, e.editor(t, 9001), "2026-11-26")
}

// --- players ------------------------------------------------------------------------------------

func TestDailyIsTheSameForEveryoneButShuffledPerPlayer(t *testing.T) {
	e := newEnv(t)
	e.openToday(t)
	b := bank(t)
	p1 := e.telegramLogin(3010, "a")
	p2 := e.telegramLogin(3011, "b")
	ed := e.editor(t, 3012)

	var set dayView
	e.must(200, "GET", "/v1/admin/daily/2026-11-26", ed, nil, &set)

	qs1, _ := e.playDaily(p1.AccessToken, b, fast)
	qs2, _ := e.playDaily(p2.AccessToken, b, fast)

	differs := false
	for i := range qs1 {
		if qs1[i].QuestionID != qs2[i].QuestionID || qs1[i].QuestionID != set.ids()[i] {
			t.Fatalf("question %d is not the same for everyone: %s %s %s", i, qs1[i].QuestionID, qs2[i].QuestionID, set.ids()[i])
		}
		for k := range qs1[i].Choices {
			if qs1[i].Choices[k].En != qs2[i].Choices[k].En {
				differs = true
			}
		}
	}
	if !differs {
		t.Fatal("two players saw every choice in the same order")
	}

	// The answer never travels with the question.
	var body map[string]any
	q := e.telegramLogin(3013, "c")
	e.must(200, "POST", "/v1/daily/next", q.AccessToken, nil, &body)
	served, _ := body["question"].(map[string]any)
	if served == nil {
		t.Fatalf("no question: %+v", body)
	}
	for _, leak := range []string{"correctPick", "fact", "answer"} {
		if _, ok := served[leak]; ok {
			t.Fatalf("a served question carries %q", leak)
		}
	}
}

// --- scoring and timing --------------------------------------------------------------------------

func TestDailyScoringTimingAndSeen(t *testing.T) {
	e := newEnv(t)
	e.openToday(t)
	b := bank(t)
	p := e.telegramLogin(3020, "p")
	tok := p.AccessToken

	var st struct {
		Day, Status string
		Number      int
		TimeLimitMs int
	}
	e.must(200, "GET", "/v1/daily", tok, nil, &st)
	if st.Day != "2026-11-26" || st.Number != 26 || st.Status != "not_started" || st.TimeLimitMs != 20000 {
		t.Fatalf("state: %+v", st)
	}
	e.must(409, "POST", "/v1/daily/answer", tok, map[string]any{"idx": 0, "pick": 0}, nil)

	phone := func(ms int) *int { return &ms }
	moves := map[int]move{
		3: {right: true, skip: true, wait: 24 * time.Second},          // never answers: past the limit and the grace
		5: {right: false, wait: time.Second},                          // wrong
		7: {right: true, wait: 6 * time.Second, client: phone(100)},   // the phone claims 0.1s; the server saw 6s
		8: {right: true, wait: 6 * time.Second, client: phone(5500)},  // a fair phone figure is kept
		9: {right: true, wait: 4 * time.Second, client: phone(30000)}, // claiming more than the server saw is held down
	}
	qs, answers := e.playDaily(tok, b, func(i int, q *served) move {
		if m, ok := moves[i]; ok {
			return m
		}
		return move{right: true, wait: 3 * time.Second}
	})

	total, correct, totalMs := 0, 0, int64(0)
	for i, a := range answers {
		level := qs[i].Difficulty
		var want int
		var wantMs time.Duration
		switch i {
		case 3:
			wantMs = question.QuestionTime
		case 5:
			wantMs = time.Second
		case 7:
			wantMs = 3 * time.Second // 6s on the server, held to 6s - 3s
			want = question.ScoreAnswer(level, true, wantMs, question.QuestionTime)
		case 8:
			wantMs = 5500 * time.Millisecond
			want = question.ScoreAnswer(level, true, wantMs, question.QuestionTime)
		case 9:
			wantMs = 4 * time.Second
			want = question.ScoreAnswer(level, true, wantMs, question.QuestionTime)
		default:
			wantMs = 3 * time.Second
			want = question.ScoreAnswer(level, true, wantMs, question.QuestionTime)
		}
		wantMark := map[int]string{3: "timeout", 5: "wrong"}[i]
		if wantMark == "" {
			wantMark = "correct"
			correct++
		}
		if a.Mark != wantMark || a.Points != want || a.ElapsedMs != wantMs.Milliseconds() {
			t.Fatalf("q%d (%s): %+v, want %s %d points %v", i, level, a, wantMark, want, wantMs)
		}
		total += want
		totalMs += wantMs.Milliseconds()
		if a.Score != total {
			t.Fatalf("running score %d, want %d", a.Score, total)
		}
		if i == 5 && a.CorrectPick != rightPick(b, qs[5]) {
			t.Fatalf("the right answer was revealed as %d", a.CorrectPick)
		}
	}
	// The points depend on the level: easy 10, medium 20, hard 30 as the base.
	for i, q := range qs {
		if base := question.BasePoints[q.Difficulty]; answers[i].Mark == "correct" && answers[i].Points < base {
			t.Fatalf("q%d scored %d, below its %d base", i, answers[i].Points, base)
		}
	}
	if !answers[9].Finished {
		t.Fatal("the last answer should finish the challenge")
	}

	// Answering twice is refused; the summary has the total time for tie-breaks.
	e.must(409, "POST", "/v1/daily/answer", tok, map[string]any{"idx": 9, "pick": 0}, nil)
	var n struct {
		Finished bool `json:"finished"`
		Summary  struct {
			Score, Correct, TotalMs int
			Answers                 []struct{ Mark string }
		} `json:"summary"`
	}
	e.must(200, "POST", "/v1/daily/next", tok, nil, &n)
	if !n.Finished || n.Summary.Score != total || n.Summary.Correct != correct || int64(n.Summary.TotalMs) != totalMs || len(n.Summary.Answers) != 10 {
		t.Fatalf("summary: %+v (want score %d, %d right, %dms)", n.Summary, total, correct, totalMs)
	}

	ctx := context.Background()
	var flagged bool
	if err := e.pool.QueryRow(ctx, `SELECT flagged FROM daily_attempts WHERE user_id = $1`, p.User.ID).Scan(&flagged); err != nil {
		t.Fatal(err)
	}
	if flagged {
		t.Fatal("a player answering in a few seconds was flagged")
	}

	// Every question counts as seen, even the one that timed out, so category play won't serve it.
	var seen, daily int
	if err := e.pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE source = 'daily')
		FROM player_seen WHERE user_id = $1`, p.User.ID).Scan(&seen, &daily); err != nil {
		t.Fatal(err)
	}
	if seen != 10 || daily != 10 {
		t.Fatalf("%d seen, %d from the daily", seen, daily)
	}
	// Today's questions are marked as used today, and feed the question stats.
	var usedToday, answered int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM questions WHERE last_daily_day = '2026-11-26'`).Scan(&usedToday); err != nil {
		t.Fatal(err)
	}
	if err := e.pool.QueryRow(ctx, `SELECT coalesce(sum(first_answered), 0) FROM question_stats`).Scan(&answered); err != nil {
		t.Fatal(err)
	}
	if usedToday != 10 || answered != 10 {
		t.Fatalf("%d used today, %d first answers counted", usedToday, answered)
	}
}

func TestDailyFlagsBotsAndMovesOnToTheNextDay(t *testing.T) {
	e := newEnv(t)
	e.openToday(t)
	b := bank(t)
	bot := e.telegramLogin(3030, "bot")

	var n nextRes
	e.must(200, "POST", "/v1/daily/next", bot.AccessToken, nil, &n)
	// Walk away from the first question: the next call counts it as a timeout.
	e.advance(time.Minute)
	e.must(200, "POST", "/v1/daily/next", bot.AccessToken, nil, &n)
	if n.Question.Idx != 1 {
		t.Fatalf("abandoned question not skipped: %+v", n.Question)
	}
	for i := 1; i < question.DefaultDailyCount; i++ {
		if i > 1 {
			e.must(200, "POST", "/v1/daily/next", bot.AccessToken, nil, &n)
		}
		e.advance(400 * time.Millisecond)
		var a answerRes
		e.must(200, "POST", "/v1/daily/answer", bot.AccessToken,
			// The phone says it took 20ms, but the server measured 400ms.
			map[string]any{"idx": i, "pick": rightPick(b, n.Question), "clientMs": 20}, &a)
	}
	var flagged bool
	var reason string
	var correct int
	if err := e.pool.QueryRow(context.Background(), `SELECT flagged, flag_reason, correct FROM daily_attempts WHERE user_id = $1`,
		bot.User.ID).Scan(&flagged, &reason, &correct); err != nil {
		t.Fatal(err)
	}
	if !flagged || correct != 9 {
		t.Fatalf("bot not flagged: flagged=%v reason=%q correct=%d", flagged, reason, correct)
	}

	// The next day is a new day. Nobody has picked and approved it, so players are told it isn't ready
	// rather than being given one (after refreshing the long-expired access token).
	e.advance(24 * time.Hour)
	var s session
	e.must(200, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": bot.RefreshToken}, &s)
	var st struct{ Day, Status string }
	e.must(200, "GET", "/v1/daily", s.AccessToken, nil, &st)
	if st.Day != "2026-11-27" || st.Status != "unavailable" {
		t.Fatalf("next day: %+v", st)
	}
}

// --- leaderboard ---------------------------------------------------------------------------------

func TestDailyLeaderboard(t *testing.T) {
	e := newEnv(t)
	e.openToday(t)
	b := bank(t)

	type result struct {
		tok string
		id  int64
	}
	var players []result
	for i := 0; i < 4; i++ {
		s := e.telegramLogin(int64(3060+i), fmt.Sprintf("player%d", i))
		players = append(players, result{s.AccessToken, s.User.ID})
	}
	e.must(401, "GET", "/v1/daily/leaderboard", "", nil, nil)

	var board struct {
		Day     string `json:"day"`
		Players int    `json:"players"`
		Top     []struct {
			Rank    int    `json:"rank"`
			Name    string `json:"name"`
			Score   int    `json:"score"`
			TotalMs int    `json:"totalMs"`
			Me      bool   `json:"me"`
		} `json:"top"`
		Me *struct {
			Rank  int `json:"rank"`
			Score int `json:"score"`
		} `json:"me"`
	}
	e.must(200, "GET", "/v1/daily/leaderboard", players[0].tok, nil, &board)
	if board.Players != 0 || len(board.Top) != 0 || board.Me != nil {
		t.Fatalf("an empty day: %+v", board)
	}

	// Player 0 is right and quick, 1 is right and slower, 2 gets half wrong, 3 is a bot.
	e.playDaily(players[0].tok, b, func(i int, q *served) move { return move{right: true, wait: 4 * time.Second} })
	e.playDaily(players[1].tok, b, func(i int, q *served) move { return move{right: true, wait: 9 * time.Second} })
	e.playDaily(players[2].tok, b, func(i int, q *served) move { return move{right: i%2 == 0, wait: 5 * time.Second} })
	e.playDaily(players[3].tok, b, func(i int, q *served) move { return move{right: true, wait: 300 * time.Millisecond} })

	// The bot's run is flagged and kept off the board, but it still sees a rank of its own.
	e.must(200, "GET", "/v1/daily/leaderboard", players[3].tok, nil, &board)
	if board.Players != 3 || len(board.Top) != 3 || board.Me == nil || board.Me.Rank < 1 {
		t.Fatalf("board: %+v", board)
	}
	for _, line := range board.Top {
		if line.Me {
			t.Fatal("a flagged player is on the board")
		}
	}
	e.must(200, "GET", "/v1/daily/leaderboard", players[0].tok, nil, &board)
	if board.Top[0].Rank != 1 || !board.Top[0].Me || board.Top[1].Rank != 2 || board.Top[2].Rank != 3 ||
		board.Top[0].Score <= board.Top[1].Score || board.Top[1].Score <= board.Top[2].Score {
		t.Fatalf("ranking: %+v", board.Top)
	}
	if board.Me == nil || board.Me.Rank != 1 {
		t.Fatalf("me: %+v", board.Me)
	}
	e.must(200, "GET", "/v1/daily/leaderboard", players[2].tok, nil, &board)
	if board.Me == nil || board.Me.Rank != 3 {
		t.Fatalf("player 2's rank: %+v", board.Me)
	}

	// Equal scores are split by total time; equal time too means equal rank.
	ctx := context.Background()
	exec := func(sql string, args ...any) {
		if _, err := e.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE daily_attempts SET score = 200, total_ms = 40000 WHERE user_id = $1`, players[0].id)
	exec(`UPDATE daily_attempts SET score = 200, total_ms = 55000 WHERE user_id = $1`, players[1].id)
	e.must(200, "GET", "/v1/daily/leaderboard", players[1].tok, nil, &board)
	if board.Top[0].TotalMs != 40000 || board.Top[1].TotalMs != 55000 || board.Me.Rank != 2 {
		t.Fatalf("tie-break: %+v me=%+v", board.Top, board.Me)
	}
	exec(`UPDATE daily_attempts SET total_ms = 40000 WHERE user_id = $1`, players[1].id)
	e.must(200, "GET", "/v1/daily/leaderboard", players[1].tok, nil, &board)
	if board.Top[0].Rank != 1 || board.Top[1].Rank != 1 || board.Me.Rank != 1 {
		t.Fatalf("a dead heat: %+v", board.Top)
	}

	// Other days: yesterday is empty, tomorrow doesn't exist yet.
	e.must(200, "GET", "/v1/daily/leaderboard?day=2026-11-25", players[0].tok, nil, &board)
	if board.Players != 0 {
		t.Fatalf("yesterday: %+v", board)
	}
	e.must(400, "GET", "/v1/daily/leaderboard?day=2026-11-27", players[0].tok, nil, nil)
	e.must(400, "GET", "/v1/daily/leaderboard?day=nonsense", players[0].tok, nil, nil)
}

// --- daily and category play share one bank ------------------------------------------------------

func TestDailyQuestionsJoinCategoryPlayLaterAndNeverToThoseWhoSawThem(t *testing.T) {
	e := newEnv(t)
	e.seed()
	b := bank(t)
	ctx := context.Background()
	p := e.telegramLogin(3070, "p")
	tok := p.AccessToken

	// Every General question is reserved for the Daily Challenge, so there is nothing to play yet.
	e.must(409, "POST", "/v1/topics/general/rounds", tok, nil, nil)

	// Release 40 of them as if their daily date was long ago, and say this player saw five already.
	released := []string{}
	rows, err := e.pool.Query(ctx, `UPDATE questions SET last_daily_day = '2026-09-01'
		WHERE id IN (SELECT id FROM questions WHERE category_id = 'general' AND daily_eligible ORDER BY ord LIMIT 40)
		RETURNING id`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		released = append(released, id)
	}
	rows.Close()
	if len(released) != 40 {
		t.Fatalf("released %d", len(released))
	}
	inPool := map[string]bool{}
	for _, id := range released {
		inPool[id] = true
	}
	seenBefore := map[string]bool{}
	for _, id := range released[:5] {
		seenBefore[id] = true
		if _, err := e.pool.Exec(ctx, `INSERT INTO player_seen (user_id, seen_key, question_id, last_correct, source)
			VALUES ($1, $2, $2, true, 'daily')`, p.User.ID, id); err != nil {
			t.Fatal(err)
		}
	}

	pl := &player{e: e, b: b, tok: tok}
	r := pl.start("general", "auto")
	if len(r.Items) != 10 {
		t.Fatalf("round of %d", len(r.Items))
	}
	for _, it := range r.Items {
		if !inPool[it.QuestionID] {
			t.Fatalf("%s is still reserved for the Daily Challenge", it.QuestionID)
		}
		if seenBefore[it.QuestionID] {
			t.Fatalf("%s was seen in a daily set but served again", it.QuestionID)
		}
	}

	// A question scheduled for an upcoming day is held back even once its old daily date has passed.
	e.approvedDay(t, e.editor(t, 9002), "2026-11-28")
	var scheduled string
	if err := e.pool.QueryRow(ctx, `SELECT i->>'questionId' FROM daily_sets d, jsonb_array_elements(items) i
		WHERE d.day = '2026-11-28' LIMIT 1`).Scan(&scheduled); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE questions SET last_daily_day = '2026-09-01' WHERE id = $1`, scheduled); err != nil {
		t.Fatal(err)
	}
	var cat string
	_ = e.pool.QueryRow(ctx, `SELECT category_id FROM questions WHERE id = $1`, scheduled).Scan(&cat)
	var topics struct {
		Topics []struct {
			ID         string `json:"id"`
			UnseenLeft int    `json:"unseenLeft"`
		} `json:"topics"`
	}
	e.must(200, "GET", "/v1/topics", tok, nil, &topics)
	before := map[string]int{}
	for _, tp := range topics.Topics {
		before[tp.ID] = tp.UnseenLeft
	}
	if _, err := e.pool.Exec(ctx, `UPDATE daily_sets SET items = '[]' WHERE day = '2026-11-28'`); err != nil {
		t.Fatal(err)
	}
	e.must(200, "GET", "/v1/topics", tok, nil, &topics)
	for _, tp := range topics.Topics {
		if tp.ID == cat && tp.UnseenLeft != before[cat]+1 {
			t.Fatalf("%s: unseen went %d -> %d once %s left the schedule, want +1", cat, before[cat], tp.UnseenLeft, scheduled)
		}
	}
}

// --- editing metadata ----------------------------------------------------------------------------

func TestQuestionMetadataAndExposureWarning(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 3080)
	e.telegramLogin(3081, "p") // someone who will have "seen" the question

	var qs struct {
		Questions []struct {
			ID      string `json:"id"`
			Version int    `json:"version"`
		} `json:"questions"`
	}
	e.must(200, "GET", "/v1/admin/questions?category=science&status=published", ed, nil, &qs)
	target := qs.Questions[0]

	var q map[string]any
	e.must(200, "PATCH", "/v1/admin/questions/"+target.ID, ed, map[string]any{
		"tags": []string{" Rivers", "rivers", "Cities"}, "groupId": " twin-1 ", "levelLocked": true,
		"expiresAt": "2027-01-31T00:00:00Z", "version": target.Version,
	}, &q)
	if fmt.Sprint(q["tags"]) != "[rivers cities]" || q["groupId"] != "twin-1" || q["levelLocked"] != true || q["expiresAt"] == nil {
		t.Fatalf("metadata: %+v", q)
	}
	e.must(200, "PATCH", "/v1/admin/questions/"+target.ID, ed, map[string]any{"clearExpiry": true, "groupId": ""}, &q)
	if q["expiresAt"] != nil || q["groupId"] != nil {
		t.Fatalf("cleared: %+v", q)
	}
	e.must(400, "PATCH", "/v1/admin/questions/"+target.ID, ed, map[string]any{"tags": []string{"a", "b", "c", "d", "e", "f", "g", "h", "i"}}, nil)

	// Reserve a question for the Daily Challenge after a player has seen it: the editor is told.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO player_seen (user_id, seen_key, question_id, last_correct, source)
		SELECT u.id, $1, $1, true, 'topic' FROM users u WHERE NOT u.role = 'admin'`, target.ID); err != nil {
		t.Fatal(err)
	}
	e.must(200, "PATCH", "/v1/admin/questions/"+target.ID, ed, map[string]any{"daily": true}, &q)
	exp, _ := q["exposure"].(map[string]any)
	if exp == nil || exp["players"] != float64(1) {
		t.Fatalf("exposure: %+v", q["exposure"])
	}
	var after map[string]any
	e.must(200, "PATCH", "/v1/admin/questions/"+target.ID, ed, map[string]any{"daily": false}, &after)
	if after["exposure"] != nil {
		t.Fatalf("no warning is needed when removing the flag: %+v", after["exposure"])
	}
}
