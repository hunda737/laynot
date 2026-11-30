package question

import (
	"fmt"
	"math/rand/v2"
	"testing"
)

func rnd(seed uint64) func() float64 { return rand.New(rand.NewPCG(seed, seed+1)).Float64 }

// bankOf builds candidates: perLevel questions at each level spread over the given categories.
func bankOf(perLevel int, categories ...string) []DailyCand {
	var out []DailyCand
	for _, lvl := range []string{"easy", "medium", "hard"} {
		for i := 0; i < perLevel; i++ {
			cat := categories[i%len(categories)]
			id := fmt.Sprintf("%s-%s-%02d", cat, lvl[:1], i)
			out = append(out, DailyCand{ID: id, SeenKey: id, Category: cat, Level: lvl})
		}
	}
	return out
}

func levels(set []DailyCand) map[string]int {
	m := map[string]int{}
	for _, c := range set {
		m[c.Level]++
	}
	return m
}

func codes(w []Warning) map[string]int {
	m := map[string]int{}
	for _, x := range w {
		m[x.Code]++
	}
	return m
}

func build(cands []DailyCand, rand func() float64) []DailyCand {
	return BuildDaily(cands, nil, DefaultDailyCount, rand, 1)
}

func TestDailyMixFor(t *testing.T) {
	for _, c := range []struct {
		n                  int
		easy, medium, hard int
	}{
		{10, 4, 4, 2}, // the default: 4 easy, 4 medium, 2 hard
		{5, 2, 2, 1},
		{1, 0, 1, 0},
		{3, 1, 1, 1},
		{20, 8, 8, 4},
		{0, 0, 0, 0},
	} {
		got := DailyMixFor(c.n)
		if got[0].Level != "easy" || got[1].Level != "medium" || got[2].Level != "hard" ||
			got[0].Count != c.easy || got[1].Count != c.medium || got[2].Count != c.hard {
			t.Errorf("DailyMixFor(%d) = %+v, want %d/%d/%d", c.n, got, c.easy, c.medium, c.hard)
		}
		if sum := got[0].Count + got[1].Count + got[2].Count; sum != c.n {
			t.Errorf("DailyMixFor(%d) adds up to %d", c.n, sum)
		}
	}
}

func TestBuildDailyMixAndCaps(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	for seed := uint64(1); seed <= 40; seed++ {
		set := build(cands, rnd(seed))
		if len(set) != DefaultDailyCount {
			t.Fatalf("seed %d: %d questions", seed, len(set))
		}
		if l := levels(set); l["easy"] != 4 || l["medium"] != 4 || l["hard"] != 2 {
			t.Fatalf("seed %d: mix %v", seed, l)
		}
		// Ordered easy to hard.
		for i := 1; i < len(set); i++ {
			if levelOrder[set[i].Level] < levelOrder[set[i-1].Level] {
				t.Fatalf("seed %d: not ordered easy to hard: %v", seed, set)
			}
		}
		cats := map[string]int{}
		keys := map[string]bool{}
		for _, c := range set {
			cats[c.Category]++
			if keys[c.SeenKey] {
				t.Fatalf("seed %d: %s twice", seed, c.SeenKey)
			}
			keys[c.SeenKey] = true
		}
		for cat, n := range cats {
			if n > DailyMaxPerCategory {
				t.Fatalf("seed %d: %d questions from %s", seed, n, cat)
			}
		}
		if w := CheckDaily("2026-11-26", set, DefaultDailyCount); len(w) != 0 {
			t.Fatalf("seed %d: a clean pool should give a clean set, got %v", seed, w)
		}
	}
}

func TestBuildDailyHonoursADifferentCount(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	for _, n := range []int{1, 3, 5, 8, 15, 20} {
		set := BuildDaily(cands, nil, n, rnd(7), 1)
		if len(set) != n {
			t.Fatalf("count %d: got %d questions", n, len(set))
		}
		want := DailyMixFor(n)
		got := levels(set)
		for _, m := range want {
			if got[m.Level] != m.Count {
				t.Errorf("count %d: %s %d, want %d", n, m.Level, got[m.Level], m.Count)
			}
		}
	}
}

func TestBuildDailyKeepsWhatTheEditorPicked(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	// The editor picked two hard questions and one easy one, in that order.
	keep := []DailyCand{cands[24], cands[25], cands[0]} // hard, hard, easy (bankOf lists easy, then medium, then hard)
	var pool []DailyCand
	for _, c := range cands {
		if c.ID != keep[0].ID && c.ID != keep[1].ID && c.ID != keep[2].ID {
			pool = append(pool, c)
		}
	}
	set := BuildDaily(pool, keep, DefaultDailyCount, rnd(3), 1)
	if len(set) != DefaultDailyCount {
		t.Fatalf("got %d questions", len(set))
	}
	got := map[string]bool{}
	for _, c := range set {
		if got[c.ID] {
			t.Fatalf("%s twice", c.ID)
		}
		got[c.ID] = true
	}
	for _, k := range keep {
		if !got[k.ID] {
			t.Fatalf("the editor's pick %s was dropped: %v", k.ID, set)
		}
	}
	// The picks count towards the mix, so the fill adds only what is missing: 3 easy and 4 medium.
	if l := levels(set); l["easy"] != 4 || l["medium"] != 4 || l["hard"] != 2 {
		t.Fatalf("mix %v", l)
	}
	for i := 1; i < len(set); i++ {
		if levelOrder[set[i].Level] < levelOrder[set[i-1].Level] {
			t.Fatalf("not ordered easy to hard: %v", set)
		}
	}
}

func TestBuildDailyNeverGoesPastTheCountWhenPicksAreLopsided(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	keep := cands[24:28] // four hard, though a set of ten wants two
	var pool []DailyCand
	for _, c := range cands {
		if c.Level != "hard" || c.ID > keep[3].ID {
			pool = append(pool, c)
		}
	}
	if set := BuildDaily(pool, keep, DefaultDailyCount, rnd(1), 1); len(set) != DefaultDailyCount {
		t.Fatalf("got %d questions, want %d", len(set), DefaultDailyCount)
	}
	// A full day is left as it is.
	full := BuildDaily(cands[:10], cands[10:20], DefaultDailyCount, rnd(1), 1)
	if len(full) != 10 {
		t.Fatalf("a full day grew to %d", len(full))
	}
}

func TestBuildDailyIsRepeatableForADayAndVariesBetweenDays(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	a := build(cands, seeded("daily:2026-11-26"))
	b := build(cands, seeded("daily:2026-11-26"))
	c := build(cands, seeded("daily:2026-11-27"))
	if fmt.Sprint(a) != fmt.Sprint(b) {
		t.Fatal("filling the same day again changed the set")
	}
	if fmt.Sprint(a) == fmt.Sprint(c) {
		t.Fatal("two days got the same set")
	}
}

func TestBuildDailyPrefersNeverUsedThenOldest(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	// Mark every easy question as used recently, except two never used and one used long ago.
	for i := range cands {
		if cands[i].Level == "easy" {
			cands[i].LastDay = "2026-11-20"
		}
	}
	var never, old []string
	for i := range cands {
		if cands[i].Level != "easy" {
			continue
		}
		switch len(never) {
		case 0, 1:
			cands[i].LastDay = ""
			never = append(never, cands[i].ID)
		default:
			if len(old) == 0 {
				cands[i].LastDay = "2026-01-05"
				old = append(old, cands[i].ID)
			}
		}
	}
	set := build(cands, rnd(3))
	got := map[string]bool{}
	for _, c := range set[:4] { // the easy slots
		got[c.ID] = true
	}
	for _, id := range append(never, old...) {
		if !got[id] {
			t.Fatalf("%s should be among the easy picks: %v", id, set[:4])
		}
	}
}

func TestBuildDailyAvoidsSubtopicBackToBack(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography", "football", "science", "movies")
	for i := range cands {
		cands[i].Subtopic = []string{"rivers", "cities", "history"}[i%3]
	}
	for seed := uint64(1); seed <= 30; seed++ {
		set := build(cands, rnd(seed))
		for i := 1; i < len(set); i++ {
			if set[i].Subtopic == set[i-1].Subtopic {
				t.Fatalf("seed %d: questions %d and %d share %q", seed, i-1, i, set[i].Subtopic)
			}
		}
	}
}

func TestBuildDailyBorrowsALevelWhenOneRunsOut(t *testing.T) {
	var cands []DailyCand
	for _, c := range bankOf(12, "ethiopia", "geography", "football", "science", "movies") {
		if c.Level != "hard" {
			cands = append(cands, c)
		}
	}
	set := build(cands, rnd(1))
	if len(set) != DefaultDailyCount {
		t.Fatalf("got %d questions", len(set))
	}
	w := CheckDaily("2026-11-26", set, DefaultDailyCount)
	if codes(w)["mix"] != 1 {
		t.Fatalf("a set with no hard questions should warn about the mix: %v", w)
	}
}

func TestBuildDailyAllowsThirdFromACategoryOnlyAsALastResort(t *testing.T) {
	cands := bankOf(12, "ethiopia", "geography") // only two categories: five of ten must come from each
	set := build(cands, rnd(1))
	if len(set) != DefaultDailyCount {
		t.Fatalf("got %d questions, a thin pool should still fill a set", len(set))
	}
	if codes(CheckDaily("2026-11-26", set, DefaultDailyCount))["category"] != 1 {
		t.Fatal("the over-represented categories should be flagged")
	}
	// The difficulty ramp is kept; category variety is what gives way.
	if l := levels(set); l["easy"] != 4 || l["medium"] != 4 || l["hard"] != 2 {
		t.Fatalf("the mix was sacrificed to the category cap: %v", l)
	}
}

func TestBuildDailyShortPool(t *testing.T) {
	set := build(bankOf(2, "ethiopia", "geography", "football"), rnd(1))
	if len(set) != 6 {
		t.Fatalf("got %d from a pool of 6", len(set))
	}
	if codes(CheckDaily("2026-11-26", set, DefaultDailyCount))["size"] != 1 {
		t.Fatal("a short set should be flagged")
	}
	if got := build(nil, rnd(1)); len(got) != 0 {
		t.Fatalf("got %d from nothing", len(got))
	}
}

func TestCheckDailyAgainstADifferentTarget(t *testing.T) {
	set := BuildDaily(bankOf(12, "ethiopia", "geography", "football", "science", "movies"), nil, 5, rnd(1), 1)
	if w := CheckDaily("2026-11-26", set, 5); len(w) != 0 {
		t.Fatalf("a set of 5 is right when 5 are wanted: %v", w)
	}
	if codes(CheckDaily("2026-11-26", set, 10))["size"] != 1 {
		t.Fatal("the same set is short when 10 are wanted")
	}
}

func TestCheckDailyReuseAndReleasedWarnings(t *testing.T) {
	set := build(bankOf(12, "ethiopia", "geography", "football", "science", "movies"), rnd(1))
	set[0].LastDay = "2026-11-16" // 10 days earlier: too soon to repeat
	set[1].LastDay = "2026-10-01" // 56 days earlier: it has been in category play since, so players may know it
	set[2].LastDay = "2026-05-01" // long ago and released too
	w := CheckDaily("2026-11-26", set, DefaultDailyCount)
	c := codes(w)
	if c["reuse"] != 1 || c["released"] != 2 {
		t.Fatalf("warnings: %v", w)
	}
	if w[0].Code != "reuse" || w[0].Question != set[0].ID {
		t.Fatalf("the reuse warning should name the question: %v", w)
	}
}

// A bank shaped like the real one: General is most of it, and a few categories have only a handful of
// daily questions. Filled a day at a time as AutofillWeek does, each day taking from what is left.
func TestWeekSpreadsThinCategoriesInsteadOfSpendingThemFirst(t *testing.T) {
	supply := map[string][3]int{ // easy, medium, hard
		"general": {30, 40, 30}, "ethiopia": {4, 5, 4}, "geography": {5, 3, 4}, "science": {4, 6, 3},
		"movies": {4, 5, 4}, "football": {2, 0, 0}, "entertainment": {3, 0, 0}, "books": {4, 0, 0},
	}
	var pool []DailyCand
	for cat, n := range supply {
		for li, lvl := range []string{"easy", "medium", "hard"} {
			for i := 0; i < n[li]; i++ {
				id := fmt.Sprintf("%s-%s-%02d", cat, lvl[:1], i)
				pool = append(pool, DailyCand{ID: id, SeenKey: id, Category: cat, Level: lvl})
			}
		}
	}

	general, scienceDays := make([]int, ScheduleDays), 0
	for day := 0; day < ScheduleDays; day++ {
		set := BuildDaily(pool, nil, DefaultDailyCount, rnd(uint64(day+1)), ScheduleDays-day)
		if len(set) != DefaultDailyCount {
			t.Fatalf("day %d has %d questions", day+1, len(set))
		}
		used := map[string]bool{}
		hasScience := false
		for _, c := range set {
			used[c.ID] = true
			if c.Category == "general" {
				general[day]++
			}
			hasScience = hasScience || c.Category == "science"
		}
		if hasScience {
			scienceDays++
		}
		var rest []DailyCand
		for _, c := range pool {
			if !used[c.ID] {
				rest = append(rest, c)
			}
		}
		pool = rest
	}

	most := 0
	for _, g := range general {
		most = max(most, g)
	}
	t.Logf("General per day: %v; science on %d of %d days", general, scienceDays, ScheduleDays)
	// Spending the thin categories first would leave the last days all General.
	if most > 6 {
		t.Errorf("a day had %d General questions out of 10", most)
	}
	if scienceDays < ScheduleDays-2 {
		t.Errorf("science (13 questions) was spent in %d of %d days; it should be spread over the week", scienceDays, ScheduleDays)
	}
}
