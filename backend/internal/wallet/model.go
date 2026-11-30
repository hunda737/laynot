// Package wallet holds each player's lives, coins and XP on the server, so a modified app can't
// mint them. Every change is written to a ledger, which also makes retried requests safe.
package wallet

import "time"

// Starting values to tune with real data. They match app/src/lib/lives.ts and app/src/lib/economy.ts.
const (
	MaxLives      = 5
	RefillEvery   = 30 * time.Minute
	StartingCoins = 50
	AdDailyCap    = 5 // rewarded ads per player per day, across life refills and coin doubling
)

// Hint kinds a round can spend coins on.
const (
	HintFifty = "fifty" // removes two wrong choices
	HintSkip  = "skip"  // skips the question without losing a life
)

var HintCost = map[string]int{HintFifty: 30, HintSkip: 50}

// CoinsByLevel and XPByLevel are what a correct answer pays, by the question's level.
var (
	CoinsByLevel = map[string]int{"easy": 8, "medium": 10, "hard": 15}
	XPByLevel    = map[string]int{"easy": 1, "medium": 2, "hard": 3}
)

// Lives is the heart count and the moment the current refill countdown started. The anchor only
// matters while lives are below the maximum.
type Lives struct {
	Lives  int
	Anchor time.Time
}

// Settle applies the refills that happened since the anchor (port of settleLives in the app).
// next is when the following life arrives, or nil when full.
func Settle(l Lives, now time.Time, every time.Duration) (settled Lives, next *time.Time) {
	if l.Lives >= MaxLives {
		return Lives{MaxLives, now}, nil
	}
	gained := max(0, int(now.Sub(l.Anchor)/every))
	lives := min(MaxLives, l.Lives+gained)
	if lives >= MaxLives {
		return Lives{lives, now}, nil
	}
	anchor := l.Anchor.Add(time.Duration(gained) * every)
	n := anchor.Add(every)
	return Lives{lives, anchor}, &n
}

// Lose takes one life. Losing from full starts a fresh countdown; otherwise the running one continues.
func Lose(l Lives, now time.Time, every time.Duration) Lives {
	s, _ := Settle(l, now, every)
	if s.Lives <= 0 {
		return Lives{0, s.Anchor}
	}
	anchor := s.Anchor
	if s.Lives >= MaxLives {
		anchor = now
	}
	return Lives{s.Lives - 1, anchor}
}

// Gain adds one life, up to the maximum.
func Gain(l Lives, now time.Time, every time.Duration) Lives {
	s, _ := Settle(l, now, every)
	lives := min(MaxLives, s.Lives+1)
	if lives >= MaxLives {
		return Lives{lives, now}
	}
	return Lives{lives, s.Anchor}
}
