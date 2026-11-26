package question

import "unicode/utf16"

// This file ports app/src/lib/rng.ts and the picking helpers in app/src/lib/difficulty.ts bit for bit,
// so the server picks the same Daily Challenge as the app for the same day and pool.
// testdata/daily_golden.json (written by app/scripts/export-questions.mjs) pins that.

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

type pickable interface {
	pickID() string
	pickDifficulty() string
}

// fallback lists the levels to draw from, nearest first, when the chosen one runs short.
var fallback = map[string][]string{
	"easy":   {"easy", "medium", "hard"},
	"medium": {"medium", "easy", "hard"},
	"hard":   {"hard", "medium", "easy"},
}

func pickByDifficulty[T pickable](pool []T, level string, n int, rand func() float64) []T {
	if level == "mixed" {
		s := shuffle(pool, rand)
		return s[:min(n, len(s))]
	}
	var out []T
	for _, l := range fallback[level] {
		if len(out) >= n {
			break
		}
		var at []T
		for _, x := range pool {
			if x.pickDifficulty() == l {
				at = append(at, x)
			}
		}
		s := shuffle(at, rand)
		out = append(out, s[:min(n-len(out), len(s))]...)
	}
	return out
}

type rampStep struct {
	level string
	count int
}

var dailyRamp = []rampStep{{"easy", 3}, {"medium", 4}, {"hard", 3}}

const DailyCount = 10

func rampedPick[T pickable](pool []T, ramp []rampStep, rand func() float64) []T {
	var out []T
	taken := map[string]bool{}
	for _, step := range ramp {
		var left []T
		for _, x := range pool {
			if !taken[x.pickID()] {
				left = append(left, x)
			}
		}
		for _, x := range pickByDifficulty(left, step.level, step.count, rand) {
			taken[x.pickID()] = true
			out = append(out, x)
		}
	}
	return out
}

// DailyItem is one Daily Challenge question and its display order (indexes into Choices; 0 is correct).
type DailyItem struct {
	QuestionID string `json:"questionId"`
	Order      [4]int `json:"order"`
}

type poolItem struct {
	ID         string
	Difficulty string
}

func (p poolItem) pickID() string         { return p.ID }
func (p poolItem) pickDifficulty() string { return p.Difficulty }

// pickDaily is dailyQuestions() from app/src/lib/daily.ts. pool must be in bank order.
func pickDaily(day string, pool []poolItem) []DailyItem {
	rand := seeded("daily:" + day)
	var out []DailyItem
	for _, q := range rampedPick(pool, dailyRamp, rand) {
		order := shuffle([]int{0, 1, 2, 3}, rand)
		out = append(out, DailyItem{QuestionID: q.ID, Order: [4]int{order[0], order[1], order[2], order[3]}})
	}
	return out
}
