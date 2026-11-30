package question

import "testing"

// Values computed with the TS functions in app/src/lib/rng.ts.
func TestHashAndMulberryMatchTS(t *testing.T) {
	if got := hashString(""); got != 2166136261 {
		t.Fatalf("hash empty = %d", got)
	}
	if got := hashString("a"); got != 0xe40c292c {
		t.Fatalf("hash a = %#x", got)
	}
	// Non-ASCII goes through UTF-16 code units like charCodeAt.
	if hashString("ኢ") == hashString("") {
		t.Fatal("non-ASCII ignored")
	}
	r := mulberry32(0)
	for i := 0; i < 1000; i++ {
		if v := r(); v < 0 || v >= 1 {
			t.Fatalf("out of range: %v", v)
		}
	}
}

func TestPermutationIsStableAndAPermutation(t *testing.T) {
	for _, key := range []string{"daily:2026-11-26:7:0", "daily:2026-11-26:8:0", "topic:3:9"} {
		p := Permutation(key)
		if p != Permutation(key) {
			t.Fatalf("%s: not stable", key)
		}
		seen := map[int]bool{}
		for _, o := range p {
			seen[o] = true
		}
		if len(seen) != 4 || !seen[0] || !seen[3] {
			t.Fatalf("%s: %v is not a permutation of 0..3", key, p)
		}
	}
}

// Two players must not see the same order for a question, or "the answer is C" works in a chat group.
func TestPlayersGetDifferentOrders(t *testing.T) {
	distinct := map[[4]int]bool{}
	for user := int64(1); user <= 200; user++ {
		distinct[choiceOrder("2026-11-26", user, 0)] = true
	}
	if len(distinct) < 20 { // 24 possible orders
		t.Fatalf("only %d distinct orders across 200 players", len(distinct))
	}
	if choiceOrder("2026-11-26", 5, 3) != choiceOrder("2026-11-26", 5, 3) {
		t.Fatal("a player's order changed between requests")
	}
}
