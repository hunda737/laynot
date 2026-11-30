package question

import "unicode/utf16"

// A small seeded random generator, so anything derived from a key (a day's tie-breaks, a player's
// choice order) comes out the same every time without storing it. hashString and mulberry32 are the
// same as app/src/lib/rng.ts.

// hashString is FNV-1a over UTF-16 code units, like the TS version's charCodeAt loop.
func hashString(s string) uint32 {
	h := uint32(2166136261)
	for _, u := range utf16.Encode([]rune(s)) {
		h ^= uint32(u)
		h *= 16777619
	}
	return h
}

// mulberry32 returns numbers in [0, 1). Math.imul is a wrapping 32-bit multiply, which is what
// uint32 multiplication does.
func mulberry32(seed uint32) func() float64 {
	a := seed
	return func() float64 {
		a += 0x6d2b79f5
		t := a
		t = (t ^ (t >> 15)) * (t | 1)
		t ^= t + (t^(t>>7))*(t|61)
		return float64(t^(t>>14)) / 4294967296
	}
}

func seeded(key string) func() float64 { return mulberry32(hashString(key)) }

// shuffle is a Fisher–Yates shuffle into a new slice.
func shuffle[T any](items []T, rand func() float64) []T {
	out := append([]T(nil), items...)
	for i := len(out) - 1; i > 0; i-- {
		j := int(rand() * float64(i+1))
		out[i], out[j] = out[j], out[i]
	}
	return out
}

// Permutation returns a shuffled [0 1 2 3] derived from key: position k of what the player sees shows
// the choice with original index perm[k], and original index 0 is always the correct one. The same
// key always gives the same order, so nothing needs storing.
func Permutation(key string) [4]int {
	p := shuffle([]int{0, 1, 2, 3}, seeded(key))
	return [4]int{p[0], p[1], p[2], p[3]}
}
