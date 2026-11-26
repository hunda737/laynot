// Package question covers the question bank: seeding, the review workflow, player reports,
// practice rounds and the Daily Challenge the server scores.
package question

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"laynot/backend/internal/httpx"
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
}

// PlayQuestion is the shape practice modes get: the app's own Question type (first choice correct).
type PlayQuestion struct {
	ID         string       `json:"id"`
	Category   string       `json:"category"`
	Difficulty string       `json:"difficulty"`
	Text       Localized    `json:"text"`
	Choices    [4]Localized `json:"choices"`
	Fact       Localized    `json:"fact"`
}

type Category struct {
	ID        string    `json:"id"`
	SortOrder int       `json:"sortOrder"`
	Icon      string    `json:"icon"`
	Name      Localized `json:"name"`
}

// Content is the editable part of a question.
type Content struct {
	Category   string       `json:"category"`
	Difficulty string       `json:"difficulty"`
	Text       Localized    `json:"text"`
	Choices    [4]Localized `json:"choices"`
	Fact       Localized    `json:"fact"`
	Daily      bool         `json:"daily"`
}

const (
	maxTextLen   = 300
	maxChoiceLen = 120
	maxFactLen   = 500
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
	c.Difficulty = strings.TrimSpace(c.Difficulty)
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
	if len(problems) > 0 {
		return httpx.BadRequest("question_invalid", strings.Join(problems, "; "))
	}
	return nil
}

func (q *Question) Content() Content {
	return Content{Category: q.Category, Difficulty: q.Difficulty, Text: q.Text, Choices: q.Choices, Fact: q.Fact, Daily: q.Daily}
}

func (q *Question) Play() PlayQuestion {
	return PlayQuestion{ID: q.ID, Category: q.Category, Difficulty: q.Difficulty, Text: q.Text, Choices: q.Choices, Fact: q.Fact}
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
