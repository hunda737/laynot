package wallet

import (
	"testing"
	"time"
)

var t0 = time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)

func TestSettleRefillsOneLifePerInterval(t *testing.T) {
	l := Lives{Lives: 2, Anchor: t0}

	got, next := Settle(l, t0.Add(29*time.Minute), RefillEvery)
	if got.Lives != 2 || next == nil || !next.Equal(t0.Add(30*time.Minute)) {
		t.Fatalf("before the first interval: %+v next=%v", got, next)
	}

	got, next = Settle(l, t0.Add(65*time.Minute), RefillEvery)
	if got.Lives != 4 || !got.Anchor.Equal(t0.Add(60*time.Minute)) || !next.Equal(t0.Add(90*time.Minute)) {
		t.Fatalf("after 65 minutes: %+v next=%v", got, next)
	}

	// Closed for a day: capped at the maximum, and nothing is left counting down.
	got, next = Settle(l, t0.Add(24*time.Hour), RefillEvery)
	if got.Lives != MaxLives || next != nil {
		t.Fatalf("after a day: %+v next=%v", got, next)
	}
}

func TestLoseStartsCountdownOnlyFromFull(t *testing.T) {
	full := Lives{MaxLives, t0.Add(-time.Hour)}
	now := t0
	got := Lose(full, now, RefillEvery)
	if got.Lives != MaxLives-1 || !got.Anchor.Equal(now) {
		t.Fatalf("losing from full should start a fresh countdown: %+v", got)
	}

	// A second loss keeps the running countdown rather than restarting it.
	got2 := Lose(got, now.Add(10*time.Minute), RefillEvery)
	if got2.Lives != MaxLives-2 || !got2.Anchor.Equal(now) {
		t.Fatalf("countdown should continue: %+v", got2)
	}

	// Nothing below zero.
	empty := Lives{0, now}
	if got := Lose(empty, now, RefillEvery); got.Lives != 0 {
		t.Fatalf("lives went negative: %+v", got)
	}
}

func TestGainStopsAtMaximum(t *testing.T) {
	got := Gain(Lives{MaxLives - 1, t0}, t0, RefillEvery)
	if got.Lives != MaxLives {
		t.Fatalf("want full, got %+v", got)
	}
	if got := Gain(Lives{MaxLives, t0}, t0, RefillEvery); got.Lives != MaxLives {
		t.Fatalf("gain past the maximum: %+v", got)
	}
}
