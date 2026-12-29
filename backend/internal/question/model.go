// Package question covers the question bank: seeding, the review workflow, player reports,
// practice rounds and the Daily Challenge the server scores.
package question

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"laynot/backend/internal/httpx"
	"laynot/backend/internal/picture"
)

type Localized struct {
	En string `json:"en"`
	Am string `json:"am"`
}

const (
	StatusDraft     = "draft"
	StatusInReview  = "in_review"
	StatusPublished = "published"
	StatusRetired   = "retired"
)

var Difficulties = []string{"easy", "medium", "hard"}

// Question is the full record. Choices[0] is always the correct answer, the same convention as the app.
type Question struct {
	ID          string       `json:"id"`
	Category    string       `json:"category"`
	Difficulty  string       `json:"difficulty"`
	Text        Localized    `json:"text"`
	Choices     [4]Localized `json:"choices"`
	Fact        Localized    `json:"fact"`
	Picture     string       `json:"picture"` // a picture's key, or ""
	Daily       bool         `json:"daily"`
	Status      string       `json:"status"`
	Ord         int          `json:"ord"`
	Version     int          `json:"version"`
	CreatedBy   *int64       `json:"createdBy"`
	UpdatedBy   *int64       `json:"updatedBy"`
	ReviewedBy  *int64       `json:"reviewedBy"`
	CreatedAt   time.Time    `json:"createdAt"`
	UpdatedAt   time.Time    `json:"updatedAt"`
	PublishedAt *time.Time   `json:"publishedAt"`

	// Game metadata. MeasuredLevel and LastDailyDay are set by the server, never by editors.
	Tags          []string   `json:"tags"`
	GroupID       *string    `json:"groupId"`
	ExpiresAt     *time.Time `json:"expiresAt"`
	LevelLocked   bool       `json:"levelLocked"`
	MeasuredLevel *string    `json:"measuredLevel"`
	LastDailyDay  *string    `json:"lastDailyDay"`
}

// EffectiveLevel is the level the game serves the question at: the editor's when it is locked,
// otherwise what real answers say once there are enough of them, otherwise the editor's first guess.
func (q *Question) EffectiveLevel() string {
	if !q.LevelLocked && q.MeasuredLevel != nil {
		return *q.MeasuredLevel
	}
	return q.Difficulty
}

// SeenKey identifies a question for "has this player seen it": near-duplicates share a group id.
func (q *Question) SeenKey() string {
	if q.GroupID != nil && *q.GroupID != "" {
		return *q.GroupID
	}
	return q.ID
}

// Subtopic is the first tag, or "" when the question has none.
func (q *Question) Subtopic() string {
	if len(q.Tags) > 0 {
		return q.Tags[0]
	}
	return ""
}

// PlayQuestion is the shape practice modes get: the app's own Question type (first choice correct).
type PlayQuestion struct {
	ID         string       `json:"id"`
	Category   string       `json:"category"`
	Difficulty string       `json:"difficulty"`
	Text       Localized    `json:"text"`
	Choices    [4]Localized `json:"choices"`
	Fact       Localized    `json:"fact"`
	Picture    string       `json:"picture,omitempty"`
}

type Category struct {
	ID        string    `json:"id"`
	SortOrder int       `json:"sortOrder"`
	Icon      string    `json:"icon"`
	Color     string    `json:"color"`
	Name      Localized `json:"name"`
	// Hidden categories are in no new game.
	Hidden bool `json:"hidden"`
	// Servable is how many questions category play can serve now; the category is Playable from MinPlayable.
	Servable int  `json:"servable"`
	Playable bool `json:"playable"`
}

// Content is the editable part of a question.
type Content struct {
	Category   string       `json:"category"`
	Difficulty string       `json:"difficulty"`
	Text       Localized    `json:"text"`
	Choices    [4]Localized `json:"choices"`
	Fact       Localized    `json:"fact"`
	Daily      bool         `json:"daily"`
	// Picture is the key of the picture the question is about (see package picture), or "". Flags need one.
	Picture string `json:"picture"`

	// Game metadata, all optional. The first tag is the subtopic: two questions in a row never share it.
	Tags        []string   `json:"tags"`
	GroupID     string     `json:"groupId"`
	ExpiresAt   *time.Time `json:"expiresAt"`
	LevelLocked bool       `json:"levelLocked"`
}

const (
	maxTextLen   = 300
	maxChoiceLen = 120
	maxFactLen   = 500
	maxTags      = 8
	maxTagLen    = 40
	maxGroupLen  = 64
)

// Normalize trims whitespace in every field.
func (c *Content) Normalize() {
	trim := func(l *Localized) {
		l.En = strings.TrimSpace(l.En)
		l.Am = strings.TrimSpace(l.Am)
	}
	trim(&c.Text)
	trim(&c.Fact)
	for i := range c.Choices {
		trim(&c.Choices[i])
	}
	c.Category = strings.TrimSpace(c.Category)
	c.Picture = picture.Resolve(c.Picture)
	c.Difficulty = strings.TrimSpace(c.Difficulty)
	c.GroupID = strings.TrimSpace(c.GroupID)
	c.Tags = normalizeTags(c.Tags)
}

// normalizeTags lower-cases, trims and de-duplicates tags, keeping their order (the first is the subtopic).
func normalizeTags(tags []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, t := range tags {
		t = strings.ToLower(strings.TrimSpace(t))
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}

// Validate checks everything except whether the category exists (the store does that).
func (c *Content) Validate() error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }

	if c.Category == "" {
		add("category is required")
	}
	if !contains(Difficulties, c.Difficulty) {
		add("difficulty must be easy, medium or hard")
	}
	checkText := func(field string, l Localized, max int) {
		for lang, s := range map[string]string{"en": l.En, "am": l.Am} {
			switch n := utf8.RuneCountInString(s); {
			case n == 0:
				add("%s.%s is required", field, lang)
			case n > max:
				add("%s.%s is longer than %d characters", field, lang, max)
			}
		}
	}
	checkText("text", c.Text, maxTextLen)
	checkText("fact", c.Fact, maxFactLen)
	seenEn, seenAm := map[string]bool{}, map[string]bool{}
	for i, ch := range c.Choices {
		checkText(fmt.Sprintf("choices[%d]", i), ch, maxChoiceLen)
		en, am := strings.ToLower(ch.En), strings.ToLower(ch.Am)
		if (en != "" && seenEn[en]) || (am != "" && seenAm[am]) {
			add("choices[%d] repeats another choice", i)
		}
		seenEn[en], seenAm[am] = true, true
	}
	switch {
	case c.Picture != "" && !picture.ValidKey(c.Picture):
		add("picture is not a picture we have")
	case c.Picture == "" && c.Category == "flags":
		add("picture is required for a flag question")
	}
	if len(c.Tags) > maxTags {
		add("at most %d tags", maxTags)
	}
	for _, t := range c.Tags {
		if utf8.RuneCountInString(t) > maxTagLen {
			add("a tag is longer than %d characters", maxTagLen)
			break
		}
	}
	if utf8.RuneCountInString(c.GroupID) > maxGroupLen {
		add("group_id is longer than %d characters", maxGroupLen)
	}
	if len(problems) > 0 {
		return httpx.BadRequest("question_invalid", strings.Join(problems, "; "))
	}
	return nil
}

func (q *Question) Content() Content {
	c := Content{Category: q.Category, Difficulty: q.Difficulty, Text: q.Text, Choices: q.Choices, Fact: q.Fact,
		Picture: q.Picture, Daily: q.Daily, Tags: q.Tags, ExpiresAt: q.ExpiresAt, LevelLocked: q.LevelLocked}
	if q.GroupID != nil {
		c.GroupID = *q.GroupID
	}
	if c.Tags == nil {
		c.Tags = []string{}
	}
	return c
}

func (q *Question) Play() PlayQuestion {
	return PlayQuestion{ID: q.ID, Category: q.Category, Difficulty: q.Difficulty, Text: q.Text, Choices: q.Choices, Fact: q.Fact, Picture: q.Picture}
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
