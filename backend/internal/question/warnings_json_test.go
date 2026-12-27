package question

import (
	"encoding/json"
	"testing"
)

// A day with nothing wrong must be sent as "warnings": [], not null. The admin portal reads
// warnings.length, so a null crashed the Daily page after an auto-fill.
func TestMergeWarningsIsNeverNil(t *testing.T) {
	got := mergeWarnings(nil, []Warning{})
	if got == nil {
		t.Fatal("mergeWarnings(nil, empty) returned nil")
	}
	out, err := json.Marshal(got)
	if err != nil || string(out) != "[]" {
		t.Fatalf("encoded as %s (err %v), want []", out, err)
	}
}

func TestMergeWarningsPutsTheDaysOwnFirst(t *testing.T) {
	checks := []Warning{{Code: "size"}}
	found := []Warning{{Code: "retired"}}
	got := mergeWarnings(checks, found)
	if len(got) != 2 || got[0].Code != "size" || got[1].Code != "retired" {
		t.Fatalf("got %+v", got)
	}
	got[0].Code = "changed"
	if checks[0].Code != "size" {
		t.Fatal("mergeWarnings shares memory with its input")
	}
}
