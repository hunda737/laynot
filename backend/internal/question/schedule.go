package question

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// Starting values to tune with real data.
const (
	// DefaultDailyCount is the number of questions in a daily set until an admin changes the setting:
	// about three minutes to play.
	DefaultDailyCount = 10
	// MaxDailyCount is the most a set can hold (daily_answers.idx runs 0 to 19).
	MaxDailyCount       = 20
	DailyReuseDays      = 90 // wanted gap before a question appears in a daily set again
	DailyMaxPerCategory = 2
	// ScheduleDays is how many days ahead the portal shows and the auto-fill works on.
	ScheduleDays = 7
)

// LevelCount is how many questions of one level a set aims for.
type LevelCount struct {
	Level string `json:"level"`
	Count int    `json:"count"`
}

var levelOrder = map[string]int{"easy": 0, "medium": 1, "hard": 2}

// DailyMixFor is the difficulty mix of a set of n questions, easy to hard: 40% easy, 20% hard and the
// rest medium, so 10 gives 4, 4 and 2. Beginners stay in the game while the hard ones separate the
// top players.
func DailyMixFor(n int) []LevelCount {
	n = max(n, 0)
	easy := (4*n + 5) / 10 // round(0.4 n)
	hard := (2*n + 5) / 10 // round(0.2 n)
	medium := max(n-easy-hard, 0)
	return []LevelCount{{"easy", easy}, {"medium", medium}, {"hard", hard}}
}

// Warning is something an editor should look at in a set. None of them stop it being played.
type Warning struct {
	Code     string `json:"code"` // size | mix | category | subtopic | reuse | released | retired | expired | hidden
	Message  string `json:"message"`
	Question string `json:"question,omitempty"`
}

// DailyCand is a question that may go into a daily set.
type DailyCand struct {
	ID       string
	SeenKey  string
	Category string
	Level    string // the effective level
	Subtopic string
	LastDay  string // the last day it was in a daily set, or "" if never
}

var fallback = map[string][]string{
	"easy":   {"easy", "medium", "hard"},
	"medium": {"medium", "easy", "hard"},
	"hard":   {"hard", "medium", "easy"},
}

// BuildDaily is the opt-in "auto-fill": it completes a day to count questions, keeping what the editor
// already picked. Questions never used in a daily set come first, then the ones used longest ago;
// ties are broken by rand, so the same seed gives the same set. The kept questions count towards the
// mix and the category limits. For each place still empty it looks for a question that keeps every
// category to two or fewer and doesn't repeat the previous subtopic. The difficulty ramp is the point
// of a daily set, so when the bank is thin it gives up category variety first (allowing a third, then
// any number, from one category) and subtopic variety before that, and only borrows a neighbouring
// level when a level has nothing left at all. Whatever it gave up shows in CheckDaily's warnings. The
// result, kept questions included, is ordered easy to hard.
//
// daysLeft is how many days, this one included, the candidates have to last. A category with few
// questions is held to its fair share of them (supply / daysLeft, at least one a day) before any
// category goes past two, so a thin category isn't used up in the first days and a big one doesn't take
// a whole set at the end. cands must not contain the kept questions.
func BuildDaily(cands, keep []DailyCand, count int, rand func() float64, daysLeft int) []DailyCand {
	sorted := shuffle(cands, rand)
	sort.SliceStable(sorted, func(i, j int) bool {
		a, b := sorted[i].LastDay, sorted[j].LastDay
		if a == "" || b == "" {
			return a == "" && b != ""
		}
		return a < b
	})

	taken := map[string]bool{}
	perCat := map[string]int{}
	var out []DailyCand
	prevSub := ""
	take := func(c DailyCand) {
		taken[c.SeenKey] = true
		perCat[c.Category]++
		prevSub = c.Subtopic
		out = append(out, c)
	}
	have := map[string]int{}
	for _, c := range keep {
		take(c)
		have[c.Level]++
	}

	find := func(level string, catCap func(string) int, sameSubtopicOK bool) (DailyCand, bool) {
		for _, c := range sorted {
			switch {
			case c.Level != level, taken[c.SeenKey]:
			case perCat[c.Category] >= catCap(c.Category):
			case !sameSubtopicOK && c.Subtopic != "" && c.Subtopic == prevSub:
			default:
				return c, true
			}
		}
		return DailyCand{}, false
	}

	supply := map[string]int{}
	for _, c := range cands {
		supply[c.Category]++
	}
	daysLeft = max(daysLeft, 1)
	fair := func(cat string) int { return max(1, (supply[cat]+daysLeft-1)/daysLeft) }
	caps := []func(cat string) int{
		func(cat string) int { return min(fair(cat), DailyMaxPerCategory) }, // two at most, fewer for a thin category
		fair, // a big category may go past two, up to its fair share, before a thin one does
		func(cat string) int { return max(fair(cat), DailyMaxPerCategory) },
		func(string) int { return 1 << 30 },
	}
	for _, step := range DailyMixFor(count) {
		for n := have[step.Level]; n < step.Count && len(out) < count; n++ {
		slot:
			for _, lvl := range fallback[step.Level] {
				for _, catCap := range caps {
					for _, sameSub := range []bool{false, true} {
						if c, ok := find(lvl, catCap, sameSub); ok {
							take(c)
							break slot
						}
					}
				}
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return levelOrder[out[i].Level] < levelOrder[out[j].Level] })
	return out
}

// CheckDaily lists what is off about a set of questions for a day, against the wanted size.
func CheckDaily(day string, items []DailyCand, target int) []Warning {
	var w []Warning
	add := func(code, question, format string, args ...any) {
		w = append(w, Warning{Code: code, Message: fmt.Sprintf(format, args...), Question: question})
	}
	if len(items) != target {
		add("size", "", "the set has %d questions, it should have %d", len(items), target)
	}

	got := map[string]int{}
	cats := map[string]int{}
	for _, c := range items {
		got[c.Level]++
		cats[c.Category]++
	}
	mix := DailyMixFor(target)
	mismatch := false
	for _, m := range mix {
		mismatch = mismatch || got[m.Level] != m.Count
	}
	if mismatch {
		add("mix", "", "the set has %d easy, %d medium and %d hard (aim for %d, %d and %d)",
			got["easy"], got["medium"], got["hard"], mix[0].Count, mix[1].Count, mix[2].Count)
	}
	var over []string
	for cat, n := range cats {
		if n > DailyMaxPerCategory {
			over = append(over, fmt.Sprintf("%s (%d)", cat, n))
		}
	}
	sort.Strings(over)
	if len(over) > 0 {
		add("category", "", "more than %d questions from one category: %s", DailyMaxPerCategory, strings.Join(over, ", "))
	}
	for i := 1; i < len(items); i++ {
		if items[i].Subtopic != "" && items[i].Subtopic == items[i-1].Subtopic {
			add("subtopic", items[i].ID, "questions %d and %d are both about %q", i, i+1, items[i].Subtopic)
		}
	}
	d, err := time.Parse(time.DateOnly, day)
	if err == nil {
		for _, c := range items {
			if c.LastDay == "" {
				continue
			}
			last, err := time.Parse(time.DateOnly, c.LastDay)
			if err != nil {
				continue
			}
			gap := int(d.Sub(last).Hours() / 24)
			switch {
			case gap >= ReleaseDays:
				// It has been in category play since, so some players may know the answer already.
				add("released", c.ID, "%s was in the daily set on %s and has been in category play since, so some players may know it", c.ID, c.LastDay)
			case gap < DailyReuseDays:
				add("reuse", c.ID, "%s was in the daily set %d days earlier (%s)", c.ID, gap, c.LastDay)
			}
		}
	}
	return w
}
