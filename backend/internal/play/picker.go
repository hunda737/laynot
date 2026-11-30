// Package play serves Topic Play: rounds of questions picked per player from one category.
// picker.go and progress.go are pure functions (no database, no clock, no global randomness) so the
// rules can be tested exactly.
package play

import (
	"sort"
	"time"
)

// Starting values to tune with real data.
const (
	RoundSize = 10
	// MissedAfter is how long a missed question rests before it can come back.
	MissedAfter = 24 * time.Hour
	// ImpressionScale sets how strongly new questions are favoured: weight = 1 / (1 + shown/scale).
	ImpressionScale = 50.0
)

var levels = []string{"easy", "medium", "hard"}

func levelIndex(l string) int {
	for i, x := range levels {
		if x == l {
			return i
		}
	}
	return 0
}

// fallback lists the levels to look at, nearest first, for a slot wanting that level.
var fallback = map[string][]string{
	"easy":   {"easy", "medium", "hard"},
	"medium": {"medium", "easy", "hard"},
	"hard":   {"hard", "medium", "easy"},
}

// Candidate is one question that may be served to this player.
type Candidate struct {
	ID          string
	SeenKey     string // the question's group id, or its own id
	Level       string // the effective level
	Subtopic    string // "" when untagged
	Shown       int    // how many times it has been served to anyone
	Seen        bool   // this player has answered it (or its twin) before
	LastSeenAt  time.Time
	LastCorrect bool
}

// Pick is a chosen question and the level it is served at (used for XP and coins).
type Pick struct {
	ID    string
	Level string
}

// Slots returns the level each position of a round asks for.
//
// Auto: 7 at the player's own level, 2 one below (warm-up and confidence), 1 one above (a stretch).
// At the ends of the scale the missing neighbour becomes the player's own level. Manual: every slot
// is the chosen level.
func Slots(mode, own string) []string {
	out := make([]string, RoundSize)
	if mode != "auto" {
		for i := range out {
			out[i] = mode
		}
		return out
	}
	i := levelIndex(own)
	below, above := own, own
	if i > 0 {
		below = levels[i-1]
	}
	if i < len(levels)-1 {
		above = levels[i+1]
	}
	// A below question opens the round; the stretch sits in the last third.
	template := []string{below, own, own, own, below, own, own, own, above, own}
	copy(out, template)
	return out
}

// BuildRound picks up to RoundSize questions. For each slot it works down three tiers:
//
//  1. unseen          weighted towards questions few people have answered, so new ones calibrate fast
//  2. missed before   only after MissedAfter, the one missed longest ago first
//  3. seen            the one seen longest ago first
//
// A tier is tried at the slot's level, then at the nearest other levels, before the next tier: a
// question the player has never seen at a neighbouring level beats a repeat at their own. Within a
// tier it avoids repeating the previous question's subtopic when it has the choice. No question
// (or near-duplicate) appears twice in a round.
func BuildRound(mode, own string, cands []Candidate, now time.Time, rand func() float64) []Pick {
	byLevel := map[string][]Candidate{}
	for _, c := range cands {
		byLevel[c.Level] = append(byLevel[c.Level], c)
	}
	for _, l := range byLevel {
		sort.Slice(l, func(i, j int) bool { return l[i].ID < l[j].ID }) // stable order for seeded tests
	}

	taken := map[string]bool{}
	prevSub := ""
	var out []Pick
	for _, want := range Slots(mode, own) {
		c, ok := pickOne(want, byLevel, taken, prevSub, now, rand)
		if !ok {
			break // nothing left at all
		}
		taken[c.SeenKey] = true
		prevSub = c.Subtopic
		out = append(out, Pick{ID: c.ID, Level: c.Level})
	}
	return out
}

func tierOf(c Candidate, now time.Time) int {
	switch {
	case !c.Seen:
		return 1
	case !c.LastCorrect && now.Sub(c.LastSeenAt) >= MissedAfter:
		return 2
	default:
		return 3
	}
}

func pickOne(want string, byLevel map[string][]Candidate, taken map[string]bool, prevSub string,
	now time.Time, rand func() float64) (Candidate, bool) {
	for tier := 1; tier <= 3; tier++ {
		for _, lvl := range fallback[want] {
			var pool []Candidate
			for _, c := range byLevel[lvl] {
				if !taken[c.SeenKey] && tierOf(c, now) == tier {
					pool = append(pool, c)
				}
			}
			if len(pool) == 0 {
				continue
			}
			if prevSub != "" {
				var other []Candidate
				for _, c := range pool {
					if c.Subtopic != prevSub {
						other = append(other, c)
					}
				}
				if len(other) > 0 {
					pool = other
				}
			}
			if tier == 1 {
				return weighted(pool, rand), true
			}
			sort.SliceStable(pool, func(i, j int) bool { return pool[i].LastSeenAt.Before(pool[j].LastSeenAt) })
			return pool[0], true
		}
	}
	return Candidate{}, false
}

// weighted picks at random, favouring questions that have been shown less.
func weighted(pool []Candidate, rand func() float64) Candidate {
	w := make([]float64, len(pool))
	var sum float64
	for i, c := range pool {
		w[i] = 1 / (1 + float64(c.Shown)/ImpressionScale)
		sum += w[i]
	}
	r := rand() * sum
	for i := range pool {
		if r < w[i] {
			return pool[i]
		}
		r -= w[i]
	}
	return pool[len(pool)-1]
}
