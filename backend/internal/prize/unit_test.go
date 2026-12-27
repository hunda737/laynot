package prize

import (
	"reflect"
	"testing"

	"laynot/backend/internal/question"
)

func TestChoose(t *testing.T) {
	// st builds a standing; days and adult default to an eligible player unless overridden.
	type p struct {
		id    int64
		name  string
		adult bool
		days  int
	}
	mk := func(ps ...p) []question.Standing {
		var out []question.Standing
		for i, x := range ps {
			out = append(out, question.Standing{UserID: x.id, Rank: i + 1, Name: x.name, Adult: x.adult, Score: 1000 - i, DaysPlayed: x.days})
		}
		return out
	}
	tests := []struct {
		name        string
		standings   []question.Standing
		winners     []int64
		skipped     map[int64][]string
		skippedSeen int
	}{
		{"top three eligible", mk(p{1, "a", true, 5}, p{2, "b", true, 3}, p{3, "c", true, 7}, p{4, "d", true, 7}), []int64{1, 2, 3}, nil, 0},
		{"exactly the minimum days is enough", mk(p{1, "a", true, 3}), []int64{1}, nil, 0},
		{"two days isn't", mk(p{1, "a", true, 2}, p{2, "b", true, 3}), []int64{2}, map[int64][]string{1: {question.ReasonTooFewDays}}, 1},
		{"not an adult is skipped and the next one moves up",
			mk(p{1, "a", false, 7}, p{2, "b", true, 7}, p{3, "c", true, 7}, p{4, "d", true, 7}),
			[]int64{2, 3, 4}, map[int64][]string{1: {question.ReasonNotAdult}}, 1},
		{"no name",
			mk(p{1, "  ", true, 7}, p{2, "b", true, 7}),
			[]int64{2}, map[int64][]string{1: {question.ReasonNoName}}, 1},
		{"several reasons at once",
			mk(p{1, "", false, 1}, p{2, "b", true, 4}),
			[]int64{2}, map[int64][]string{1: {question.ReasonNoName, question.ReasonNotAdult, question.ReasonTooFewDays}}, 1},
		{"fewer eligible players than prizes",
			mk(p{1, "a", true, 4}, p{2, "b", false, 4}),
			[]int64{1}, map[int64][]string{2: {question.ReasonNotAdult}}, 1},
		{"nobody played", nil, nil, nil, 0},
		{"players ranked below the last winner aren't listed as skipped",
			mk(p{1, "a", true, 4}, p{2, "b", true, 4}, p{3, "c", true, 4}, p{4, "d", false, 4}),
			[]int64{1, 2, 3}, nil, 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			winners, skipped, total := choose(tc.standings)
			var got []int64
			for _, w := range winners {
				got = append(got, w.UserID)
			}
			if !reflect.DeepEqual(got, tc.winners) {
				t.Fatalf("winners %v, want %v", got, tc.winners)
			}
			gotSkipped := map[int64][]string{}
			for _, s := range skipped {
				gotSkipped[s.UserID] = s.Reasons
			}
			want := tc.skipped
			if want == nil {
				want = map[int64][]string{}
			}
			if !reflect.DeepEqual(gotSkipped, want) || total != tc.skippedSeen {
				t.Fatalf("skipped %v (total %d), want %v (%d)", gotSkipped, total, want, tc.skippedSeen)
			}
			if skipped == nil {
				t.Fatal("skipped must be an empty list, not nil, so it serialises as []")
			}
		})
	}
}

func TestChooseCapsTheSkippedList(t *testing.T) {
	var st []question.Standing
	for i := 0; i < maxSkipped+50; i++ {
		st = append(st, question.Standing{UserID: int64(i + 1), Rank: i + 1, Name: "x", Adult: true, DaysPlayed: 1})
	}
	winners, skipped, total := choose(st)
	if len(winners) != 0 || len(skipped) != maxSkipped || total != maxSkipped+50 {
		t.Fatalf("winners=%d skipped=%d total=%d", len(winners), len(skipped), total)
	}
}

func TestRotation(t *testing.T) {
	sponsors := []Sponsor{{ID: 10}, {ID: 20}, {ID: 30}}
	if pickRotation(nil, "2026-11-23") != nil {
		t.Fatal("no sponsors, no pick")
	}
	if got := pickRotation(sponsors[:1], "2026-11-23"); got == nil || got.ID != 10 {
		t.Fatalf("a single sponsor always wins: %+v", got)
	}
	tests := []struct {
		week  string
		index int
		id    int64
	}{
		{"2026-01-05", 0, 10}, // the anchor week
		{"2026-01-12", 1, 20},
		{"2026-01-19", 2, 30},
		{"2026-01-26", 3, 10}, // wraps
		{"2026-11-23", 46, 20},
		{"2025-12-29", -1, 30}, // before the anchor still rotates, like the app's non-negative modulo
	}
	for _, tc := range tests {
		if got := rotationIndex(tc.week); got != tc.index {
			t.Errorf("rotationIndex(%s) = %d, want %d", tc.week, got, tc.index)
		}
		if got := pickRotation(sponsors, tc.week); got == nil || got.ID != tc.id {
			t.Errorf("pickRotation(%s) = %+v, want sponsor %d", tc.week, got, tc.id)
		}
	}
}

func TestAmountsOrDefault(t *testing.T) {
	if got := amountsOrDefault(nil); !reflect.DeepEqual(got, []int{3000, 1500, 750}) {
		t.Fatalf("defaults: %v", got)
	}
	if got := amountsOrDefault([]int{10, 5, 1}); !reflect.DeepEqual(got, []int{10, 5, 1}) {
		t.Fatalf("custom: %v", got)
	}
	// The default slice is a copy: changing it must not change the package's defaults.
	d := amountsOrDefault(nil)
	d[0] = 1
	if DefaultAmounts[0] != 3000 {
		t.Fatal("DefaultAmounts was modified through the returned slice")
	}
}

func TestSponsorValidation(t *testing.T) {
	t.Run("name", func(t *testing.T) {
		for in, ok := range map[string]bool{"PS Market": true, "  PS   Market ": true, "": false, "   ": false, string(make([]rune, 81)): false} {
			got, err := cleanName(in)
			if (err == nil) != ok {
				t.Errorf("cleanName(%q): err=%v, want ok=%v", in, err, ok)
			}
			if ok && got != "PS Market" {
				t.Errorf("cleanName(%q) = %q", in, got)
			}
		}
	})
	t.Run("colour", func(t *testing.T) {
		for in, ok := range map[string]bool{"#b5386a": true, "#B5386A": true, "B5386A": false, "#fff": false, "red": false, "": false} {
			if _, err := cleanColor(in); (err == nil) != ok {
				t.Errorf("cleanColor(%q): err=%v, want ok=%v", in, err, ok)
			}
		}
		if got, _ := cleanColor("#b5386a"); got != "#B5386A" {
			t.Errorf("colours are upper-cased: %q", got)
		}
	})
	t.Run("url", func(t *testing.T) {
		for in, ok := range map[string]bool{"": true, "https://psmarket.et/logo.png": true, "http://x.et": true, "ftp://x.et": false,
			"javascript:alert(1)": false, "//x.et": false, "psmarket.et": false} {
			if _, err := cleanURL(in); (err == nil) != ok {
				t.Errorf("cleanURL(%q): err=%v, want ok=%v", in, err, ok)
			}
		}
	})
	t.Run("phones", func(t *testing.T) {
		got, err := cleanPhones([]string{"0941709229", "+251 94 170 9229", "0950029922"})
		if err != nil || !reflect.DeepEqual(got, []string{"+251941709229", "+251950029922"}) {
			t.Fatalf("normalised and de-duplicated: %v (%v)", got, err)
		}
		if _, err := cleanPhones([]string{"12345"}); err == nil {
			t.Fatal("a bad number must be refused")
		}
		if _, err := cleanPhones(make([]string, 6)); err == nil {
			t.Fatal("more than five numbers must be refused")
		}
		if got, err := cleanPhones(nil); err != nil || got == nil || len(got) != 0 {
			t.Fatalf("no numbers is an empty list: %v (%v)", got, err)
		}
	})
	t.Run("tagline", func(t *testing.T) {
		if _, err := cleanTagline(Localized{En: string(make([]rune, 161))}); err == nil {
			t.Fatal("too long")
		}
		if got, err := cleanTagline(Localized{En: " hi ", Am: " ሰላም "}); err != nil || got.En != "hi" || got.Am != "ሰላም" {
			t.Fatalf("trimmed: %+v (%v)", got, err)
		}
	})
}
