package play

import "testing"

// run feeds results (true = correct) through Advance and returns the last state.
func run(level string, w Window, results ...bool) (string, Window, string) {
	change := ""
	for _, r := range results {
		var c string
		level, w, c = Advance(level, w, r)
		if c != "" {
			change = c
		}
	}
	return level, w, change
}

func repeat(v bool, n int) []bool {
	out := make([]bool, n)
	for i := range out {
		out[i] = v
	}
	return out
}

func TestMovesUpAfterEightOfTen(t *testing.T) {
	results := append(repeat(true, 8), false, false)
	level, w, change := run("easy", Window{}, results...)
	if level != "medium" || change != "up" || w.N != 0 {
		t.Fatalf("level=%s change=%q window=%+v", level, change, w)
	}
}

func TestSevenOfTenStays(t *testing.T) {
	level, _, change := run("easy", Window{}, append(repeat(true, 7), repeat(false, 3)...)...)
	if level != "easy" || change != "" {
		t.Fatalf("level=%s change=%q", level, change)
	}
}

func TestNeedsAFullWindow(t *testing.T) {
	// Nine right in a row is not enough on its own: judge on ten answers.
	level, _, change := run("easy", Window{}, repeat(true, 9)...)
	if level != "easy" || change != "" {
		t.Fatalf("level=%s change=%q", level, change)
	}
}

func TestMovesDownAfterThreeOrFewerOfTen(t *testing.T) {
	level, w, change := run("hard", Window{}, append(repeat(true, 3), repeat(false, 7)...)...)
	if level != "medium" || change != "down" || w.N != 0 {
		t.Fatalf("level=%s change=%q window=%+v", level, change, w)
	}
}

func TestNeverBelowEasyOrAboveHard(t *testing.T) {
	if level, _, change := run("easy", Window{}, repeat(false, 10)...); level != "easy" || change != "" {
		t.Fatalf("easy: level=%s change=%q", level, change)
	}
	if level, _, change := run("hard", Window{}, repeat(true, 10)...); level != "hard" || change != "" {
		t.Fatalf("hard: level=%s change=%q", level, change)
	}
}

func TestWindowRolls(t *testing.T) {
	// Ten wrong then ten right: the old misses roll out, and the player climbs after the window is all right.
	_, w, _ := run("medium", Window{}, repeat(false, 5)...)
	level, _, change := run("medium", w, repeat(true, 10)...)
	if level != "hard" || change != "up" {
		t.Fatalf("level=%s change=%q", level, change)
	}
}
