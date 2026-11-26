package question

import (
	"strings"
	"testing"
	"time"
)

func TestScoreAnswerMatchesApp(t *testing.T) {
	cases := []struct {
		correct bool
		elapsed time.Duration
		want    int
	}{
		{false, time.Second, 0},
		{true, 0, 150},
		{true, 7500 * time.Millisecond, 125},
		{true, 15 * time.Second, 100},
		{true, 20 * time.Second, 100},
		{true, -time.Second, 150},
		{true, 1 * time.Second, 147}, // 100 + round(50*14/15) = 100 + round(46.67)
	}
	for _, c := range cases {
		if got := ScoreAnswer(c.correct, c.elapsed, QuestionTime); got != c.want {
			t.Errorf("ScoreAnswer(%v, %v) = %d, want %d", c.correct, c.elapsed, got, c.want)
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
