package question

import "testing"

func TestMondayOf(t *testing.T) {
	for _, c := range []struct{ day, want string }{
		{"2026-11-23", "2026-11-23"}, // a Monday is its own week's start
		{"2026-11-26", "2026-11-23"},
		{"2026-11-29", "2026-11-23"}, // Sunday belongs to the week before it
		{"2026-11-30", "2026-11-30"},
		{"2026-01-01", "2025-12-29"}, // across a year
	} {
		if got := mondayOf(c.day); got != c.want {
			t.Errorf("mondayOf(%s) = %s, want %s", c.day, got, c.want)
		}
	}
}

func TestAddDays(t *testing.T) {
	if got := addDays("2026-11-23", 6); got != "2026-11-29" {
		t.Errorf("got %s", got)
	}
	if got := addDays("2026-12-30", 3); got != "2027-01-02" {
		t.Errorf("got %s", got)
	}
}

func TestWeeklyBestDaysMatchesSQL(t *testing.T) {
	if weeklyBestSQL != "5" || WeeklyBestDays != 5 {
		t.Fatalf("the app's weekly board counts the best 5 days; got %d / %s", WeeklyBestDays, weeklyBestSQL)
	}
}
