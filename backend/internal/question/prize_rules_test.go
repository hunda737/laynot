package question

import (
	"reflect"
	"testing"
)

func TestPrizeReasons(t *testing.T) {
	tests := []struct {
		name  string
		pname string
		adult bool
		days  int
		want  []string
	}{
		{"eligible", "ayele", true, 3, nil},
		{"eligible with more days", "ayele", true, 7, nil},
		{"two days", "ayele", true, 2, []string{ReasonTooFewDays}},
		{"not an adult", "ayele", false, 5, []string{ReasonNotAdult}},
		{"no name", "", true, 5, []string{ReasonNoName}},
		{"a blank name is no name", "   ", true, 5, []string{ReasonNoName}},
		{"everything wrong", "", false, 0, []string{ReasonNoName, ReasonNotAdult, ReasonTooFewDays}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := PrizeReasons(tc.pname, tc.adult, tc.days); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
	if MinDaysForPrize != 3 {
		t.Fatal("the app's MIN_DAYS_FOR_PRIZE is 3 (app/src/lib/leaderboard.ts)")
	}
}
