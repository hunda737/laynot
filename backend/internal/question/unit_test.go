package question

import (
	"strings"
	"testing"
	"time"
)

func TestScoreAnswer(t *testing.T) {
	cases := []struct {
		level   string
		correct bool
		elapsed time.Duration
		want    int
	}{
		{"easy", false, time.Second, 0},
		{"hard", false, 0, 0},
		{"easy", true, 10 * time.Second, 10 + 3}, // half the time left: 10 + round(10*0.5*0.5) = 12.5 -> 13
		{"medium", true, 20 * time.Second, 20},   // no time left: base only
		{"medium", true, 30 * time.Second, 20},   // past the limit never goes below base
		{"hard", true, 5 * time.Second, 41},      // 30 + round(30*0.5*0.75) = 41.25 -> 41, the worked example
		{"hard", true, time.Second, 44},          // 30 + round(30*0.5*0.95) = 44.25 -> 44
		{"hard", true, 0, 44},                    // instant answers are scored as if they took a second
		{"hard", true, -time.Second, 44},
	}
	for _, c := range cases {
		if got := ScoreAnswer(c.level, c.correct, c.elapsed, QuestionTime); got != c.want {
			t.Errorf("ScoreAnswer(%s, %v, %v) = %d, want %d", c.level, c.correct, c.elapsed, got, c.want)
		}
	}
}

// 4 easy, 4 medium and 2 hard, all right and answered at once, is the best a player can do.
func TestPerfectSetScoresAbout270(t *testing.T) {
	total := 0
	for _, m := range DailyMixFor(10) {
		for i := 0; i < m.Count; i++ {
			total += ScoreAnswer(m.Level, true, MinScoredTime, QuestionTime)
		}
	}
	if total < 255 || total > 270 {
		t.Fatalf("a perfect set scored %d, want just under 270", total)
	}
}

// Speed adds at most half the base, so getting one more question right always beats being faster.
func TestSpeedNeverOutweighsAccuracy(t *testing.T) {
	for level, base := range BasePoints {
		instant := ScoreAnswer(level, true, 0, QuestionTime)
		slow := ScoreAnswer(level, true, QuestionTime, QuestionTime)
		if slow != base {
			t.Errorf("%s: slowest right answer scored %d, want the base %d", level, slow, base)
		}
		if instant > base+base/2 {
			t.Errorf("%s: fastest answer scored %d, more than base + half", level, instant)
		}
		if 2*slow <= instant {
			t.Errorf("%s: two slow right answers (%d) should beat one instant one (%d)", level, 2*slow, instant)
		}
	}
}

func TestScoredElapsedTrustsThePhoneOnlyWithinTolerance(t *testing.T) {
	ms := func(n int) time.Duration { return time.Duration(n) * time.Millisecond }
	ptr := func(d time.Duration) *time.Duration { return &d }
	cases := []struct {
		name   string
		server time.Duration
		client *time.Duration
		want   time.Duration
	}{
		{"no client time: the server's", ms(8000), nil, ms(8000)},
		{"slow connection: the phone's fair figure is kept", ms(8000), ptr(ms(6500)), ms(6500)},
		{"claiming far less than the server saw is held up", ms(8000), ptr(ms(500)), ms(5000)},
		{"claiming more than the server saw is held down", ms(8000), ptr(ms(12000)), ms(8000)},
		{"a quick answer can't go below zero", ms(1000), ptr(ms(0)), ms(0)},
		{"exactly the tolerance", ms(8000), ptr(ms(5000)), ms(5000)},
	}
	for _, c := range cases {
		if got := scoredElapsed(c.server, c.client); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}

func TestFlagReason(t *testing.T) {
	ms := func(xs ...int) []time.Duration {
		out := make([]time.Duration, len(xs))
		for i, x := range xs {
			out[i] = time.Duration(x) * time.Millisecond
		}
		return out
	}
	repeat := func(s string, n int) []string {
		out := make([]string, n)
		for i := range out {
			out[i] = s
		}
		return out
	}

	human := ms(4000, 3500, 6000, 2500, 8000, 5000, 3000, 7000, 4500, 9000)
	if r := flagReason(repeat("correct", 10), human); r != "" {
		t.Errorf("human flagged: %s", r)
	}
	bot := ms(900, 800, 1000, 700, 850, 950, 1100, 600, 900, 1000)
	if r := flagReason(repeat("correct", 10), bot); !strings.Contains(r, "correct answers") {
		t.Errorf("bot not flagged for fast correct answers: %q", r)
	}
	// Fast but mostly wrong: caught by the median rule instead.
	if r := flagReason(repeat("wrong", 10), bot); !strings.Contains(r, "median") {
		t.Errorf("fast guesser not flagged: %q", r)
	}
	// Timeouts don't count toward the median.
	marks := append(repeat("timeout", 6), repeat("correct", 4)...)
	if r := flagReason(marks, append(ms(15000, 15000, 15000, 15000, 15000, 15000), ms(500, 500, 500, 500)...)); r != "" {
		t.Errorf("too few picks should not flag: %q", r)
	}
}

func TestContentValidate(t *testing.T) {
	l := func(en, am string) Localized { return Localized{en, am} }
	good := Content{
		Category: "general", Difficulty: "easy",
		Text:    l(" What is 2+2? ", "2+2 ስንት ነው?"),
		Choices: [4]Localized{l("4", "4"), l("3", "3"), l("5", "5"), l("22", "22")},
		Fact:    l("Basic sums.", "መሰረታዊ ሂሳብ።"),
	}
	good.Normalize()
	if err := good.Validate(); err != nil {
		t.Fatalf("valid content rejected: %v", err)
	}
	if good.Text.En != "What is 2+2?" {
		t.Fatalf("not trimmed: %q", good.Text.En)
	}

	bad := good
	bad.Difficulty = "insane"
	bad.Text.Am = ""
	bad.Choices[3] = l("4", "አራት")
	err := bad.Validate()
	if err == nil {
		t.Fatal("bad content accepted")
	}
	for _, want := range []string{"difficulty", "text.am is required", "choices[3] repeats"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q is missing %q", err, want)
		}
	}
}

func TestDailyNumber(t *testing.T) {
	if DailyNumber(LaunchDay) != 1 || DailyNumber("2026-11-26") != 26 {
		t.Fatal("daily number off")
	}
}
