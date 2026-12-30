package question

import (
	"fmt"
	"testing"
)

// cands makes n questions of a level: ids "<prefix>1"…, held by these pools.
func cands(prefix, level string, n int, last int64, pools ...int64) []liveCand {
	out := make([]liveCand, n)
	for i := range out {
		id := fmt.Sprintf("%s%d", prefix, i+1)
		out[i] = liveCand{id: id, key: id, level: level, last: last, batch: last, pools: pools}
	}
	return out
}

func join(lists ...[]liveCand) (out []liveCand) {
	for _, l := range lists {
		out = append(out, l...)
	}
	return out
}

func tally(list []liveCand, by func(liveCand) string) map[string]int {
	out := map[string]int{}
	for _, c := range list {
		out[by(c)]++
	}
	return out
}

func byLevel(c liveCand) string { return c.level }
func byPool(c liveCand) string  { return c.id[:1] }
func byLast(c liveCand) string  { return fmt.Sprint(c.last) }

func TestPickLive(t *testing.T) {
	check := func(name string, got map[string]int, want map[string]int) {
		t.Helper()
		for k, n := range want {
			if got[k] != n {
				t.Fatalf("%s: %v, want %v", name, got, want)
			}
		}
	}
	for range 50 { // the choice is random
		full := join(cands("ae", "easy", 9, 0, 1), cands("am", "medium", 9, 0, 1), cands("ah", "hard", 9, 0, 1))
		check("ramp", tally(pickLive(full, nil, 7), byLevel), map[string]int{"easy": 2, "medium": 3, "hard": 2})

		// Unplayed questions of the wrong level come before a repeat of the right one, and before a general one.
		got := pickLive(join(cands("ae", "easy", 5, 0, 1), cands("ah", "hard", 9, 3, 1), cands("am", "medium", 9, 8, 1)), cands("g", "medium", 9, 0), 7)
		check("unplayed first, then the oldest", tally(got, byLast), map[string]int{"0": 5, "3": 2, "8": 0})
		check("no general one", tally(got, byPool), map[string]int{"g": 0})

		// General questions only fill what the pool doesn't have.
		got = pickLive(cands("a", "easy", 3, 5, 1), cands("g", "hard", 9, 0), 7)
		check("filled up", tally(got, byPool), map[string]int{"a": 3, "g": 4})

		// Three pools of very different sizes give two or three each.
		got = pickLive(join(full, cands("b", "easy", 3, 0, 2), cands("c", "hard", 100, 0, 3)), nil, 8)
		for pool, n := range tally(got, byPool) {
			if n < 2 || n > 3 {
				t.Fatalf("pool %s gave %d: %v", pool, n, got)
			}
		}

		// Near duplicates are one question.
		twins := cands("a", "easy", 6, 0, 1)
		for i := range twins {
			twins[i].key = "same"
		}
		if got := pickLive(twins, nil, 5); len(got) != 1 {
			t.Fatalf("%v", got)
		}
	}
}

func TestLiveTopicPools(t *testing.T) {
	for _, c := range []struct {
		in   LiveTopic
		want string
	}{
		{LiveTopic{}, "{0 [] }"},
		{LiveTopic{PoolID: 4}, "{4 [] }"},
		{LiveTopic{PoolIDs: []int64{4}}, "{4 [] }"},
		{LiveTopic{PoolID: 4, PoolIDs: []int64{4, 4}}, "{4 [] }"},
		{LiveTopic{PoolID: 4, PoolIDs: []int64{5, 4, 5}}, "{0 [4 5] }"},
		{LiveTopic{Category: "science"}, "{0 [] science}"},
	} {
		if got := fmt.Sprint(c.in.Normal()); got != c.want {
			t.Errorf("%v: %s, want %s", c.in, got, c.want)
		}
	}
}
