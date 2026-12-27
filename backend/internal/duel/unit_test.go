package duel

import "testing"

func ptr(n int) *int { return &n }

func TestPointsMatchTheApp(t *testing.T) {
	// app/src/lib/scoring.ts: 100 + round(50 * (15000 - ms) / 15000), ms clamped to 0..15000.
	for _, c := range []struct {
		pick   *int
		ms     int
		mark   string
		points int
	}{
		{ptr(0), 0, MarkCorrect, 150},
		{ptr(0), 15000, MarkCorrect, 100},
		{ptr(0), 7500, MarkCorrect, 125},
		{ptr(0), 3000, MarkCorrect, 140},
		{ptr(0), 20000, MarkCorrect, 100}, // slower than the limit counts as the limit
		{ptr(0), -500, MarkCorrect, 150},  // and a negative time as zero
		{ptr(0), 15, MarkCorrect, 150},    // 149.95 rounds up
		{ptr(1), 0, MarkWrong, 0},
		{ptr(3), 100, MarkWrong, 0},
		{nil, 0, MarkTimeout, 0},
	} {
		mark, pts := Points(c.pick, c.ms)
		if mark != c.mark || pts != c.points {
			t.Errorf("Points(%v, %d) = %s %d, want %s %d", c.pick, c.ms, mark, pts, c.mark, c.points)
		}
	}
}

func TestCoins(t *testing.T) {
	if Coins(500, 400) != 30 || Coins(400, 400) != 15 || Coins(0, 0) != 15 || Coins(300, 400) != 5 {
		t.Fatal("win 30, draw 15, loss 5")
	}
}
