package minigame

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestConstantsMatchTheApp(t *testing.T) {
	// app/src/lib/games/common.ts: DAILY_SOLVE_COINS, PRACTICE_REWARD, GAMES_DAILY_CAP.
	if DailySolveCoins != 15 || PracticeReward != 10 || PointsCap != 400 {
		t.Fatalf("coins %d, practice %d, cap %d: the app says 15, 10 and 400", DailySolveCoins, PracticeReward, PointsCap)
	}
	// The five daily games, and what each can buy (the *_COST constants in app/src/lib/games/).
	want := map[string]map[string]int{
		"blitz":     {"time": 20, "skip": 15},
		"groups":    {"hint": 40},
		"player":    {"choices": 25},
		"wordle-en": {"hint": 30},
		"wordle-am": {"hint": 30},
	}
	if len(Games) != len(want) {
		t.Fatalf("%d games, want %d", len(Games), len(want))
	}
	for _, g := range Games {
		if !reflect.DeepEqual(g.Spends, want[g.ID]) {
			t.Errorf("%s spends %v, want %v", g.ID, g.Spends, want[g.ID])
		}
	}
	// At most 75 coins a day from the daily games: one result per game per day.
	if len(Games)*DailySolveCoins != 75 {
		t.Fatalf("a day's daily coins are at most %d", len(Games)*DailySolveCoins)
	}
}

func TestEachGamesMaxIsItsBestSolvedResult(t *testing.T) {
	for _, g := range Games {
		if g.ID == "blitz" {
			continue // steps of ten, up to 450
		}
		if !slices.IsSorted(g.solvedPoints) || g.solvedPoints[len(g.solvedPoints)-1] != g.MaxPoints {
			t.Errorf("%s: solved points %v don't end at the max %d", g.ID, g.solvedPoints, g.MaxPoints)
		}
	}
}

func TestLookup(t *testing.T) {
	for _, id := range []string{"blitz", "groups", "player", "wordle-en", "wordle-am"} {
		if g, ok := Lookup(id); !ok || g.ID != id {
			t.Errorf("Lookup(%q) = %+v, %v", id, g, ok)
		}
	}
	// "fidel" is the Amharic Wordle in the app, not a game id of its own.
	for _, id := range []string{"", "fidel", "wordle", "Blitz", "blitz ", "chess"} {
		if _, ok := Lookup(id); ok {
			t.Errorf("Lookup(%q) should fail", id)
		}
	}
}

func TestValidResult(t *testing.T) {
	tests := []struct {
		game   string
		points int
		solved bool
		ok     bool
	}{
		// Blitz: multiples of ten up to 450; a solve needs at least ten right answers (100 points).
		{"blitz", 0, false, true},
		{"blitz", 60, false, true}, // an unsolved run keeps its points
		{"blitz", 450, true, true},
		{"blitz", 100, true, true},
		{"blitz", 90, true, false}, // can't have ten right answers with 90 points
		{"blitz", 455, true, false},
		{"blitz", 460, false, false}, // above the max
		{"blitz", 35, false, false},  // not a multiple of ten
		{"blitz", -10, false, false},
		// Groups: 100 minus 20 a mistake when solved, 0 when not.
		{"groups", 100, true, true},
		{"groups", 20, true, true},
		{"groups", 0, true, false}, // solved always scores something
		{"groups", 50, true, false},
		{"groups", 0, false, true},
		{"groups", 40, false, false}, // a fail scores nothing
		{"groups", 120, true, false},
		// Player: 60, 50, ... 10.
		{"player", 60, true, true},
		{"player", 10, true, true},
		{"player", 70, true, false},
		{"player", 5, true, false},
		{"player", 0, false, true},
		{"player", 30, false, false},
		// Wordle in both languages: 120 down to 20.
		{"wordle-en", 120, true, true},
		{"wordle-en", 20, true, true},
		{"wordle-en", 10, true, false},
		{"wordle-en", 140, true, false},
		{"wordle-en", 0, false, true},
		{"wordle-am", 100, true, true},
		{"wordle-am", 0, false, true},
		{"wordle-am", 20, false, false},
	}
	for _, tc := range tests {
		g, _ := Lookup(tc.game)
		if got := g.ValidResult(tc.points, tc.solved); got != tc.ok {
			t.Errorf("%s points=%d solved=%v: got %v, want %v", tc.game, tc.points, tc.solved, got, tc.ok)
		}
	}
}

func TestCounted(t *testing.T) {
	tests := []struct {
		name   string
		points []int
		want   []int
	}{
		{"nothing", nil, []int{}},
		{"under the cap", []int{100, 60, 120}, []int{100, 60, 120}},
		{"exactly the cap", []int{300, 100}, []int{300, 100}},
		{"the first result fills the cap, a later one counts nothing", []int{450, 100}, []int{400, 0}},
		{"a later result counts in part", []int{300, 120, 60}, []int{300, 100, 0}},
		{"arrival order decides", []int{100, 450}, []int{100, 300}},
		{"zero-point results", []int{0, 0}, []int{0, 0}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := Counted(tc.points)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("Counted(%v) = %v, want %v", tc.points, got, tc.want)
			}
		})
	}
}

func TestSpendKind(t *testing.T) {
	for in, want := range map[string][2]string{
		"game_blitz_skip":     {"blitz", "skip"},
		"game_wordle_en_hint": {"wordle-en", "hint"},
		"game_wordle_am_hint": {"wordle-am", "hint"},
	} {
		if got := spendKind(want[0], want[1]); got != in {
			t.Errorf("spendKind(%q, %q) = %q, want %q", want[0], want[1], got, in)
		}
	}
}

func TestRequestIDValidation(t *testing.T) {
	for _, tc := range []struct {
		id string
		ok bool
	}{{"", false}, {"r-1", true}, {strings.Repeat("a", 64), true}, {strings.Repeat("a", 65), false}} {
		if got := validRequestID(tc.id) == nil; got != tc.ok {
			t.Errorf("validRequestID(%d chars) = %v, want %v", len(tc.id), got, tc.ok)
		}
	}
}
