package server

import (
	"context"
	"testing"
	"time"

	"laynot/backend/internal/question"
)

func TestLevelForRate(t *testing.T) {
	for _, c := range []struct {
		correct, answered int
		level             string
		ok                bool
	}{
		{150, 199, "", false}, // not enough answers yet
		{160, 200, "easy", true},
		{150, 200, "medium", true}, // exactly 75% is not "above 75%"
		{100, 200, "medium", true},
		{80, 200, "medium", true}, // exactly 40% is not below it
		{79, 200, "hard", true},
		{0, 500, "hard", true},
	} {
		level, ok := question.LevelForRate(c.correct, c.answered)
		if level != c.level || ok != c.ok {
			t.Errorf("%d of %d: got %q %v, want %q %v", c.correct, c.answered, level, ok, c.level, c.ok)
		}
	}
}

func TestCalibrationAndAttentionList(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ctx := context.Background()
	ed := e.editor(t, 4001)

	var ids []string
	rows, err := e.pool.Query(ctx, `SELECT id FROM questions WHERE category_id = 'science' AND NOT daily_eligible ORDER BY ord LIMIT 8`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	easy, hard, medium, thin, locked, skipped, reported, expiring := ids[0], ids[1], ids[2], ids[3], ids[4], ids[5], ids[6], ids[7]

	stats := func(id string, shown, answered, correct, skips int) {
		if _, err := e.pool.Exec(ctx, `INSERT INTO question_stats (question_id, shown, answered, correct, first_answered, first_correct, skips)
			VALUES ($1, $2, $3, $4, $3, $4, $5)`, id, shown, answered, correct, skips); err != nil {
			t.Fatal(err)
		}
	}
	stats(easy, 300, 300, 290, 0) // 97% right first time
	stats(hard, 260, 250, 20, 0)  // 8%
	stats(medium, 210, 200, 110, 0)
	stats(thin, 100, 100, 99, 0) // too few answers to judge
	stats(locked, 250, 250, 5, 0)
	stats(skipped, 100, 40, 30, 40)
	if _, err := e.pool.Exec(ctx, `UPDATE questions SET level_locked = true WHERE id = $1`, locked); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE questions SET expires_at = $2 WHERE id = $1`, expiring, e.now().Add(3*24*time.Hour)); err != nil {
		t.Fatal(err)
	}

	changed, err := e.deps.Questions.Recalibrate(ctx)
	if err != nil || changed != 3 {
		t.Fatalf("recalibrated %d questions (err %v), want 3: easy, hard and medium", changed, err)
	}
	level := func(id string) *string {
		var l *string
		if err := e.pool.QueryRow(ctx, `SELECT measured_level FROM questions WHERE id = $1`, id).Scan(&l); err != nil {
			t.Fatal(err)
		}
		return l
	}
	for id, want := range map[string]string{easy: "easy", hard: "hard", medium: "medium"} {
		if l := level(id); l == nil || *l != want {
			t.Errorf("%s: measured level %v, want %s", id, l, want)
		}
	}
	for _, id := range []string{thin, locked} {
		if l := level(id); l != nil {
			t.Errorf("%s should not be calibrated, got %s", id, *l)
		}
	}
	if again, _ := e.deps.Questions.Recalibrate(ctx); again != 0 {
		t.Fatalf("a second run changed %d questions", again)
	}
	// The measured level is what the game serves; the editor's own guess is kept alongside it, and the
	// page shows what players' answers say.
	var detail struct {
		Difficulty    string  `json:"difficulty"`
		MeasuredLevel *string `json:"measuredLevel"`
		Stats         *struct {
			FirstAnswered int `json:"firstAnswered"`
			FirstCorrect  int `json:"firstCorrect"`
		} `json:"stats"`
	}
	e.must(200, "GET", "/v1/admin/questions/"+easy, ed, nil, &detail)
	if detail.MeasuredLevel == nil || *detail.MeasuredLevel != "easy" || detail.Difficulty == "" ||
		detail.Stats == nil || detail.Stats.FirstAnswered != 300 || detail.Stats.FirstCorrect != 290 {
		t.Fatalf("question detail: %+v", detail)
	}
	var untouched struct {
		Stats *struct{} `json:"stats"`
	}
	e.must(200, "GET", "/v1/admin/questions/"+reported, ed, nil, &untouched)
	if untouched.Stats != nil {
		t.Fatal("a question nobody has answered should have no stats")
	}

	// Three players report one question.
	for i := 0; i < 3; i++ {
		p := e.telegramLogin(int64(4010+i), "p")
		e.must(201, "POST", "/v1/questions/"+reported+"/report", p.AccessToken, map[string]string{"reason": "typo"}, nil)
	}

	var att struct {
		Questions []struct {
			ID, Reason, Detail string
		} `json:"questions"`
	}
	e.must(200, "GET", "/v1/admin/questions/attention", ed, nil, &att)
	got := map[string]string{}
	for _, a := range att.Questions {
		got[a.ID] = a.Reason
	}
	want := map[string]string{easy: "too_easy", hard: "too_hard", reported: "reported", skipped: "skipped", expiring: "expiring"}
	for id, reason := range want {
		if got[id] != reason {
			t.Errorf("%s: %q, want %q (all: %v)", id, got[id], reason, got)
		}
	}
	for _, id := range []string{medium, thin} {
		if r, ok := got[id]; ok {
			t.Errorf("%s shouldn't need attention but is listed as %s", id, r)
		}
	}
	e.must(403, "GET", "/v1/admin/questions/attention", e.telegramLogin(4020, "player").AccessToken, nil, nil)
}

func TestPoolHealthAndPlayableCategories(t *testing.T) {
	e := newEnv(t)
	p := e.newPlayer(t, 4030)
	ed := e.editor(t, 4031)

	// A heavy player gets through two rounds of science.
	r := p.start("science", "auto")
	for n := 0; n < 2; n++ {
		var last ansT
		for i, it := range r.Items {
			last = p.answer(r.RoundID, r.Idx+i, pickFor(p.b, it, true))
		}
		if last.Next == nil {
			t.Fatalf("round %d: no next round", n)
		}
		r = *last.Next
	}

	var h struct {
		RunwayTargetDays int `json:"runwayTargetDays"`
		Categories       []struct {
			ID       string `json:"id"`
			Playable bool   `json:"playable"`
			Servable int    `json:"servable"`
			Levels   []struct {
				Level            string   `json:"level"`
				Servable         int      `json:"servable"`
				ActivePlayers    int      `json:"activePlayers"`
				AnswersPerDayP90 float64  `json:"answersPerDayP90"`
				UnseenP10        *float64 `json:"unseenP10"`
				RunwayDays       *float64 `json:"runwayDays"`
				Status           string   `json:"status"`
			} `json:"levels"`
		} `json:"categories"`
		Daily []struct {
			Level   string  `json:"level"`
			Reserve int     `json:"reserve"`
			PerDay  int     `json:"perDay"`
			Days    float64 `json:"days"`
			Status  string  `json:"status"`
		} `json:"daily"`
	}
	e.must(200, "GET", "/v1/admin/pool/health", ed, nil, &h)
	if h.RunwayTargetDays != 14 || len(h.Categories) != 10 {
		t.Fatalf("health: %+v", h)
	}
	for _, c := range h.Categories {
		switch c.ID {
		case "science":
			if !c.Playable || c.Servable < 80 {
				t.Fatalf("science: %+v", c)
			}
			total := 0
			for _, l := range c.Levels {
				total += l.Servable
			}
			if total != c.Servable {
				t.Fatalf("levels add up to %d, category says %d", total, c.Servable)
			}
			// The player got through 20 questions today, mostly at their own level. Where they grind, the
			// unseen questions left are nowhere near 14 days' worth; a level they barely touched is fine.
			grinding := 0
			for _, l := range c.Levels {
				if l.AnswersPerDayP90 == 0 {
					continue
				}
				if l.ActivePlayers != 1 || l.UnseenP10 == nil || l.RunwayDays == nil {
					t.Fatalf("science %s: %+v", l.Level, l)
				}
				if got := *l.UnseenP10 / l.AnswersPerDayP90; got != *l.RunwayDays {
					t.Fatalf("science %s: runway %v, want unseen / answers = %v", l.Level, *l.RunwayDays, got)
				}
				wantLow := *l.RunwayDays < 14
				if wantLow != (l.Status == "low") {
					t.Fatalf("science %s: runway %.1f days but status %s", l.Level, *l.RunwayDays, l.Status)
				}
				if l.AnswersPerDayP90 >= 9 {
					grinding++
					if l.Status != "low" {
						t.Fatalf("science %s: %v answers a day should leave a low runway, got %+v", l.Level, l.AnswersPerDayP90, l)
					}
				}
			}
			if grinding == 0 {
				t.Fatal("no science level shows the player's answers")
			}
		case "general":
			if c.Playable || c.Servable != 0 {
				t.Fatalf("general is all reserved for the Daily Challenge: %+v", c)
			}
			for _, l := range c.Levels {
				if l.Status != "empty" {
					t.Fatalf("general %s: %s", l.Level, l.Status)
				}
			}
		case "movies":
			for _, l := range c.Levels {
				if l.Status != "nodata" || l.Servable == 0 {
					t.Fatalf("movies %s: %+v (nobody has played it)", l.Level, l)
				}
			}
		}
	}
	// 56 easy daily questions at 4 a day is exactly the 14 days of the schedule.
	perDay := map[string]int{"easy": 4, "medium": 4, "hard": 2}
	for _, d := range h.Daily {
		if d.PerDay != perDay[d.Level] || d.Reserve == 0 || d.Days != float64(d.Reserve)/float64(d.PerDay) || d.Status == "ok" {
			t.Fatalf("daily reserve: %+v", d)
		}
	}

	e.must(403, "GET", "/v1/admin/pool/health", p.tok, nil, nil)

	// The public category list says which categories can be played.
	var cats struct {
		Categories []struct {
			ID       string `json:"id"`
			Servable int    `json:"servable"`
			Playable bool   `json:"playable"`
		} `json:"categories"`
	}
	e.must(200, "GET", "/v1/categories", p.tok, nil, &cats)
	playable := map[string]bool{}
	for _, c := range cats.Categories {
		playable[c.ID] = c.Playable
	}
	if !playable["science"] || !playable["football"] || playable["general"] {
		t.Fatalf("playable: %v", playable)
	}
}
