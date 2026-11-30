package play

import (
	"fmt"
	"math/rand/v2"
	"testing"
	"time"
)

var now = time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)

func rng(seed uint64) func() float64 { return rand.New(rand.NewPCG(seed, seed+1)).Float64 }

func count(slots []string) map[string]int {
	m := map[string]int{}
	for _, s := range slots {
		m[s]++
	}
	return m
}

func TestSlotsAutoMix(t *testing.T) {
	for _, tc := range []struct {
		own  string
		want map[string]int
	}{
		{"medium", map[string]int{"medium": 7, "easy": 2, "hard": 1}},
		{"easy", map[string]int{"easy": 9, "medium": 1}}, // nothing below easy: those slots stay easy
		{"hard", map[string]int{"hard": 8, "medium": 2}}, // nothing above hard
	} {
		got := Slots("auto", tc.own)
		if len(got) != RoundSize {
			t.Fatalf("%s: %d slots", tc.own, len(got))
		}
		c := count(got)
		for lvl, n := range tc.want {
			if c[lvl] != n {
				t.Errorf("%s: %s = %d, want %d (%v)", tc.own, lvl, c[lvl], n, got)
			}
		}
	}
	// A below-level question opens a medium player's round and the stretch isn't first.
	s := Slots("auto", "medium")
	if s[0] != "easy" || s[0] == "hard" {
		t.Errorf("warm-up should come first: %v", s)
	}
}

func TestSlotsManual(t *testing.T) {
	for _, s := range Slots("hard", "easy") {
		if s != "hard" {
			t.Fatalf("manual mode must ignore the player's level: %v", s)
		}
	}
}

func cand(id, level string) Candidate {
	return Candidate{ID: id, SeenKey: id, Level: level}
}

func pool(level string, n int, prefix string) []Candidate {
	var out []Candidate
	for i := 0; i < n; i++ {
		out = append(out, cand(fmt.Sprintf("%s%02d", prefix, i), level))
	}
	return out
}

func ids(p []Pick) []string {
	out := make([]string, len(p))
	for i, x := range p {
		out[i] = x.ID
	}
	return out
}

func TestUnseenBeatsMissedBeatsSeen(t *testing.T) {
	seenOK := cand("a-seen-correct", "easy")
	seenOK.Seen, seenOK.LastCorrect, seenOK.LastSeenAt = true, true, now.Add(-72*time.Hour)
	missedOld := cand("b-missed-old", "easy")
	missedOld.Seen, missedOld.LastSeenAt = true, now.Add(-48*time.Hour)
	missedFresh := cand("c-missed-fresh", "easy")
	missedFresh.Seen, missedFresh.LastSeenAt = true, now.Add(-2*time.Hour) // under a day: not tier 2
	unseen := cand("d-unseen", "easy")

	got := ids(BuildRound("easy", "easy", []Candidate{seenOK, missedOld, missedFresh, unseen}, now, rng(1)))
	want := []string{"d-unseen", "b-missed-old", "a-seen-correct", "c-missed-fresh"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("order\n got %v\nwant %v", got, want)
	}
}

func TestNoQuestionTwiceInARound(t *testing.T) {
	var cands []Candidate
	for _, l := range levels {
		cands = append(cands, pool(l, 12, l[:1])...)
	}
	// Two translations of one question share a seen key.
	cands[0].SeenKey, cands[1].SeenKey = "twin", "twin"
	for seed := uint64(1); seed < 50; seed++ {
		picks := BuildRound("auto", "medium", cands, now, rng(seed))
		if len(picks) != RoundSize {
			t.Fatalf("got %d picks", len(picks))
		}
		seen := map[string]bool{}
		byID := map[string]Candidate{}
		for _, c := range cands {
			byID[c.ID] = c
		}
		for _, p := range picks {
			k := byID[p.ID].SeenKey
			if seen[k] {
				t.Fatalf("seed %d: %q appears twice", seed, k)
			}
			seen[k] = true
		}
	}
}

func TestAvoidsSameSubtopicBackToBack(t *testing.T) {
	var cands []Candidate
	for i := 0; i < 10; i++ {
		c := cand(fmt.Sprintf("x%02d", i), "easy")
		c.Subtopic = "rivers"
		cands = append(cands, c)
		d := cand(fmt.Sprintf("y%02d", i), "easy")
		d.Subtopic = "cities"
		cands = append(cands, d)
	}
	byID := map[string]Candidate{}
	for _, c := range cands {
		byID[c.ID] = c
	}
	for seed := uint64(1); seed < 30; seed++ {
		picks := BuildRound("easy", "easy", cands, now, rng(seed))
		for i := 1; i < len(picks); i++ {
			if byID[picks[i].ID].Subtopic == byID[picks[i-1].ID].Subtopic {
				t.Fatalf("seed %d: slots %d and %d share a subtopic: %v", seed, i-1, i, ids(picks))
			}
		}
	}
}

func TestSubtopicRuleRelaxesWhenThereIsNoChoice(t *testing.T) {
	var cands []Candidate
	for i := 0; i < 12; i++ {
		c := cand(fmt.Sprintf("x%02d", i), "easy")
		c.Subtopic = "rivers"
		cands = append(cands, c)
	}
	if got := BuildRound("easy", "easy", cands, now, rng(1)); len(got) != RoundSize {
		t.Fatalf("a single-subtopic pool must still fill the round, got %d", len(got))
	}
}

func TestBorrowsUnseenFromNeighbourBeforeRepeating(t *testing.T) {
	easy := pool("easy", 3, "e")
	for i := range easy {
		easy[i].Seen, easy[i].LastCorrect, easy[i].LastSeenAt = true, true, now.Add(-24*time.Hour)
	}
	medium := pool("medium", 3, "m") // unseen
	got := BuildRound("easy", "easy", append(easy, medium...), now, rng(1))
	if len(got) != 6 {
		t.Fatalf("want all 6 questions, got %d: %v", len(got), ids(got))
	}
	for _, p := range got[:3] {
		if p.Level != "medium" {
			t.Fatalf("unseen medium questions should come before easy repeats: %v", got)
		}
	}
}

func TestShortPoolReturnsWhatItHas(t *testing.T) {
	if got := BuildRound("auto", "easy", pool("easy", 4, "e"), now, rng(1)); len(got) != 4 {
		t.Fatalf("got %d", len(got))
	}
	if got := BuildRound("auto", "easy", nil, now, rng(1)); len(got) != 0 {
		t.Fatalf("got %d from nothing", len(got))
	}
}

func TestWeightsFavourQuestionsFewPeopleHaveAnswered(t *testing.T) {
	fresh, worn := cand("fresh", "easy"), cand("worn", "easy")
	fresh.Shown, worn.Shown = 0, 500
	r := rng(7)
	freshWins := 0
	const trials = 2000
	for i := 0; i < trials; i++ {
		if weighted([]Candidate{fresh, worn}, r).ID == "fresh" {
			freshWins++
		}
	}
	// weights are 1 and 1/11, so fresh should win about 92% of the time.
	if p := float64(freshWins) / trials; p < 0.88 || p > 0.96 {
		t.Fatalf("fresh won %.2f of the time, want about 0.92", p)
	}
}
