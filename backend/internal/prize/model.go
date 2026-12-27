// Package prize runs the weekly prizes: it locks in each finished week's winners, keeps the sponsors who
// fund them, and records the claim and the (manual) payout with an audit trail.
package prize

import (
	"encoding/json"
	"time"
)

// Starting values to tune. The app's demo uses the same ones.
const (
	// Places is how many players win each week (the top three; PRIZE_AMOUNTS in app/src/data/prizes.ts).
	Places = 3

	// RotationAnchor is a Monday. Weeks are counted from it to rotate sponsors round-robin, the same
	// way weeklySponsor() in app/src/data/prizes.ts does.
	RotationAnchor = "2026-01-05"

	// lockKey serialises every prize state change (settling, claiming, paying), so a payout can never
	// race a re-settle. Other advisory locks: 7301955 migrations, 7301956 question create, 7301957 schedule.
	lockKey = 7_301_958

	maxNote = 500
)

// DefaultAmounts are the prizes in Birr for first, second and third place when a week has none of its own.
var DefaultAmounts = [Places]int{3000, 1500, 750}

// Prize statuses. A prize is awarded when the week settles, claimed once the winner has given a number to
// be paid on, and paid when staff say they've sent the money.
const (
	StatusAwarded = "awarded"
	StatusClaimed = "claimed"
	StatusPaid    = "paid"
)

// Audit actions.
const (
	ActAssigned     = "assigned"
	ActSettled      = "settled"
	ActResettled    = "resettled"
	ActClaimed      = "claimed"
	ActClaimUpdated = "claim_updated"
	ActPaid         = "paid"
)

type Localized struct {
	En string `json:"en"`
	Am string `json:"am"`
}

type Sponsor struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Tagline   Localized `json:"tagline"`
	Color     string    `json:"color"` // #RRGGBB
	LogoURL   string    `json:"logoUrl"`
	LinkURL   string    `json:"linkUrl"`
	Phones    []string  `json:"phones"` // E.164
	Active    bool      `json:"active"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// SponsorInput creates a sponsor. Everything but the name is optional.
type SponsorInput struct {
	Name    string     `json:"name"`
	Tagline *Localized `json:"tagline"`
	Color   *string    `json:"color"`
	LogoURL *string    `json:"logoUrl"`
	LinkURL *string    `json:"linkUrl"`
	Phones  []string   `json:"phones"`
	Active  *bool      `json:"active"`
}

// SponsorPatch changes a sponsor; absent fields are left alone.
type SponsorPatch struct {
	Name    *string    `json:"name"`
	Tagline *Localized `json:"tagline"`
	Color   *string    `json:"color"`
	LogoURL *string    `json:"logoUrl"`
	LinkURL *string    `json:"linkUrl"`
	Phones  *[]string  `json:"phones"`
	Active  *bool      `json:"active"`
}

// Prize is one winner's prize as staff see it.
type Prize struct {
	ID         int64      `json:"id"`
	WeekStart  string     `json:"weekStart"`
	Place      int        `json:"place"`
	UserID     int64      `json:"userId"`
	Name       string     `json:"name"` // the winner's name when the week settled
	Amount     int        `json:"amount"`
	SponsorID  *int64     `json:"sponsorId"`
	Rank       int        `json:"rank"`
	Score      int        `json:"score"`
	Correct    int        `json:"correct"`
	TotalMs    int        `json:"totalMs"`
	DaysPlayed int        `json:"daysPlayed"`
	Status     string     `json:"status"`
	Claimed    bool       `json:"claimed"`
	ClaimPhone *string    `json:"claimPhone"` // admins only
	ClaimedAt  *time.Time `json:"claimedAt"`
	PaidBy     *int64     `json:"paidBy"`
	PaidByName *string    `json:"paidByName"`
	PaidAt     *time.Time `json:"paidAt"`
	PaidNote   string     `json:"paidNote"`
}

// Skipped is a player who ranked above the last winner but wasn't eligible, and why.
type Skipped struct {
	UserID     int64    `json:"userId"`
	Name       string   `json:"name"`
	Rank       int      `json:"rank"`
	Score      int      `json:"score"`
	DaysPlayed int      `json:"daysPlayed"`
	Reasons    []string `json:"reasons"` // no_name, not_adult, too_few_days
}

type Event struct {
	ID        int64           `json:"id"`
	PrizeID   *int64          `json:"prizeId"`
	Action    string          `json:"action"`
	ActorID   *int64          `json:"actorId"` // null: the system
	ActorName *string         `json:"actorName"`
	Note      string          `json:"note"`
	Data      json.RawMessage `json:"data"`
	CreatedAt time.Time       `json:"createdAt"`
}

// WeekView is one week for staff: who won, who was skipped, and everything that happened to it.
type WeekView struct {
	WeekStart string     `json:"weekStart"`
	WeekEnd   string     `json:"weekEnd"`
	Final     bool       `json:"final"` // the week is over, so it can be settled
	Settled   bool       `json:"settled"`
	SettledAt *time.Time `json:"settledAt"`
	SettledBy *int64     `json:"settledBy"` // null: the system
	Sponsor   *Sponsor   `json:"sponsor"`   // the frozen one once settled, otherwise what rotation would pick now
	Assigned  bool       `json:"assigned"`  // the sponsor or amounts were set by hand
	Amounts   []int      `json:"amounts"`
	Winners   []Prize    `json:"winners"`
	Skipped   []Skipped  `json:"skipped"`
	Events    []Event    `json:"events"`
}

// WeekSummary is one row of the list of weeks.
type WeekSummary struct {
	WeekStart   string     `json:"weekStart"`
	WeekEnd     string     `json:"weekEnd"`
	Final       bool       `json:"final"`
	Settled     bool       `json:"settled"`
	SettledAt   *time.Time `json:"settledAt"`
	SponsorName *string    `json:"sponsorName"`
	Winners     int        `json:"winners"`
	Claimed     int        `json:"claimed"` // claimed or paid
	Paid        int        `json:"paid"`
	TotalAmount int        `json:"totalAmount"`
}

// Eligibility is how a player stands for the current week's prize (the app's prizeEligibility()).
type Eligibility struct {
	SignedUp   bool `json:"signedUp"`
	Adult      bool `json:"adult"`
	EnoughDays bool `json:"enoughDays"`
	DaysPlayed int  `json:"daysPlayed"`
	Eligible   bool `json:"eligible"`
}

// MyPrize is a prize as its winner sees it.
type MyPrize struct {
	ID         int64      `json:"id"`
	WeekStart  string     `json:"weekStart"`
	Place      int        `json:"place"`
	Amount     int        `json:"amount"`
	Sponsor    *Sponsor   `json:"sponsor"`
	Status     string     `json:"status"`
	ClaimPhone *string    `json:"claimPhone"`
	ClaimedAt  *time.Time `json:"claimedAt"`
	PaidAt     *time.Time `json:"paidAt"`
}

// Current is the prize on offer this week, and the caller's standing for it.
type Current struct {
	WeekStart   string      `json:"weekStart"`
	WeekEnd     string      `json:"weekEnd"`
	Sponsor     *Sponsor    `json:"sponsor"`
	Amounts     []int       `json:"amounts"`
	MinDays     int         `json:"minDays"`
	Eligibility Eligibility `json:"eligibility"`
	Claimable   []MyPrize   `json:"claimable"` // the caller's prizes still waiting for a payout number
}

// Winner is a public line of last week's winners.
type Winner struct {
	Place  int    `json:"place"`
	Name   string `json:"name"`
	Score  int    `json:"score"`
	Amount int    `json:"amount"`
	Status string `json:"status"`
	Me     bool   `json:"me,omitempty"`
}

// LastWeek is last week's result for players.
type LastWeek struct {
	WeekStart string   `json:"weekStart"`
	WeekEnd   string   `json:"weekEnd"`
	Settled   bool     `json:"settled"`
	Sponsor   *Sponsor `json:"sponsor"`
	Amounts   []int    `json:"amounts"`
	Winners   []Winner `json:"winners"`
	Me        *MyPrize `json:"me"`
}
