package question

import (
	"reflect"
	"testing"
)

func TestStreakOf(t *testing.T) {
	last := func(s string) *string { return &s }
	for _, c := range []struct {
		name string
		days []string
		want Streak
	}{
		{"never played", nil, Streak{Days: []string{}}},
		{"today extends yesterday, across a month", []string{"2026-12-31", "2027-01-01"}, Streak{2, 2, last("2027-01-01"), []string{"2026-12-31", "2027-01-01"}}},
		{"alive until today ends", []string{"2026-12-30", "2026-12-31"}, Streak{2, 2, last("2026-12-31"), []string{"2026-12-30", "2026-12-31"}}},
		{"broken, best kept", []string{"2026-12-01", "2026-12-02", "2026-12-03", "2026-12-29"}, Streak{0, 3, last("2026-12-29"), []string{"2026-12-29"}}},
	} {
		if got := streakOf(c.days, "2027-01-01"); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}
