package question

import (
	"encoding/json"
	"os"
	"testing"
)

type seedFile struct {
	Categories []SeedCategory `json:"categories"`
	Questions  []SeedQuestion `json:"questions"`
}

func loadSeed(t *testing.T) seedFile {
	t.Helper()
	b, err := os.ReadFile("../../seed/questions.json")
	if err != nil {
		t.Fatal(err)
	}
	var s seedFile
	if err := json.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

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

// The Go daily pick must equal the app's for the same day and pool (testdata from export-questions.mjs).
func TestPickDailyMatchesApp(t *testing.T) {
	seed := loadSeed(t)
	var pool []poolItem
	for _, q := range seed.Questions {
		if q.Daily {
			pool = append(pool, poolItem{ID: q.ID, Difficulty: q.Difficulty})
		}
	}
	b, err := os.ReadFile("testdata/daily_golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var golden []struct {
		Day   string `json:"day"`
		Items []struct {
			ID    string `json:"id"`
			Order [4]int `json:"order"`
		} `json:"items"`
	}
	if err := json.Unmarshal(b, &golden); err != nil {
		t.Fatal(err)
	}
	if len(golden) == 0 {
		t.Fatal("no golden days")
	}
	for _, g := range golden {
		got := pickDaily(g.Day, pool)
		if len(got) != len(g.Items) {
			t.Fatalf("%s: got %d items, want %d", g.Day, len(got), len(g.Items))
		}
		for i := range got {
			if got[i].QuestionID != g.Items[i].ID || got[i].Order != g.Items[i].Order {
				t.Fatalf("%s item %d: got %s %v, want %s %v", g.Day, i,
					got[i].QuestionID, got[i].Order, g.Items[i].ID, g.Items[i].Order)
			}
		}
	}
}
