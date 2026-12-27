// Package scoring is the head-to-head scoring rule shared by duels and the Live Room. It is
// app/src/lib/scoring.ts: a right answer is 100 points plus a speed bonus of up to 50.
package scoring

import "math"

const (
	// LimitMs is the time a question allows. A slower answer counts as this.
	LimitMs = 15000

	basePoints  = 100
	bonusPoints = 50
)

// Marks.
const (
	Correct = "correct"
	Wrong   = "wrong"
	Timeout = "timeout"
)

// Points is the score of one answer. pick is the index of the bank choice the player chose (the first
// choice, 0, is the correct one) or nil for a timeout; ms is how long they took, clamped to the time
// limit. A right answer is 100 plus round(50 * (15000 - ms) / 15000); a wrong answer or a timeout is 0.
func Points(pick *int, ms int) (mark string, points int) {
	if pick == nil {
		return Timeout, 0
	}
	if *pick != 0 {
		return Wrong, 0
	}
	ms = min(max(ms, 0), LimitMs)
	return Correct, basePoints + int(math.Round(float64(bonusPoints)*float64(LimitMs-ms)/float64(LimitMs)))
}
