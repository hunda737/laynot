package room

import (
	"slices"
	"testing"
)

func TestAnswerMsClampsTheClaimToWhatTheServerCanVouchFor(t *testing.T) {
	for _, c := range []struct{ client, server, want int }{
		{3000, 3200, 3000},  // an honest phone: 200 ms of delay
		{0, 5200, 2200},     // claims to be instant: no earlier than 3 s before the server saw it
		{2300, 5200, 2300},  // a slow connection: 2.9 s of delay is believed
		{3200, 3200, 3200},  // no delay at all
		{9000, 3200, 3200},  // claims to be slower than the server saw: the server's time
		{-50, 500, 0},       // a negative claim, early in the question
		{100, 20000, 12000}, // the server saw it after the limit: capped, then the allowance applies
		{15000, 20000, 15000},
		{500, -10, 0},
	} {
		if got := AnswerMs(c.client, c.server); got != c.want {
			t.Errorf("AnswerMs(%d, %d) = %d, want %d", c.client, c.server, got, c.want)
		}
	}
}

func TestRankSharesTiesAndSortsByNameThenID(t *testing.T) {
	got := Rank([]Score{
		{ID: "c", Name: "Sara", Points: 100, Correct: 1},
		{ID: "b", Name: "dawit", Points: 300, Correct: 2},
		{ID: "a", Name: "Hana", Points: 300, Correct: 2},
		{ID: "e", Name: "Zed", Points: 100, Correct: 1},
		{ID: "d", Name: "Sara", Points: 100, Correct: 1}, // same name as c: the id breaks it
		{ID: "f", Name: "Last", Points: 0},
	})
	var order, ranks []string
	for _, s := range got {
		order = append(order, s.ID)
		ranks = append(ranks, string(rune('0'+s.Rank)))
	}
	if !slices.Equal(order, []string{"b", "a", "c", "d", "e", "f"}) || !slices.Equal(ranks, []string{"1", "1", "3", "3", "3", "6"}) {
		t.Fatalf("order %v ranks %v", order, ranks)
	}
}

func TestCoins(t *testing.T) {
	if Coins(7, 1) != 60 || Coins(3, 2) != 15 || Coins(0, 5) != 0 || Coins(0, 1) != 25 {
		t.Fatal("5 per right answer, +25 for first place")
	}
}

func TestPicksArePercentagesOfTheRoom(t *testing.T) {
	if got := Picks([]int{0, 0, 1, 3}, 4); !slices.Equal(got, []int{50, 25, 0, 25}) {
		t.Fatalf("%v", got)
	}
	// Someone who didn't answer still counts in the room: 1 of 3 picked 0.
	if got := Picks([]int{0}, 3); !slices.Equal(got, []int{33, 0, 0, 0}) {
		t.Fatalf("%v", got)
	}
	if got := Picks(nil, 0); !slices.Equal(got, []int{0, 0, 0, 0}) {
		t.Fatalf("%v", got)
	}
	if got := Picks([]int{0, 9, -1}, 3); !slices.Equal(got, []int{33, 0, 0, 0}) {
		t.Fatalf("out-of-range picks are ignored: %v", got)
	}
}
