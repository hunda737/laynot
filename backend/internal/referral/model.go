// Package referral runs the invite-a-friend program: each player has a code, a new player can attach
// one code, and when that friend has a verified phone and has finished a Daily Challenge both are paid
// through the wallet. Staff tune the amounts and caps, flag and revoke.
package referral

import (
	"encoding/json"
	"time"
)

const (
	// lockKey serialises every referral state change, so a payout can never race a revoke or a cap check.
	// Other advisory locks: 7301955 migrations, 7301956 question create, 7301957 schedule, 7301958 prizes.
	lockKey = 7_301_959

	maxNote = 500

	// settingsKey is the row in the settings table that holds the program's amounts and caps.
	settingsKey = "referrals"

	// burstWindow and burstLimit: this many invites from one inviter inside the window flags the newest.
	burstWindow = time.Hour
	burstLimit  = 10

	codeLength = 8

	// Wallet ledger kinds.
	kindReferrer = "referral"
	kindReferee  = "referral_welcome"
	kindRevoke   = "referral_revoke"
)

// Statuses. The player only sees the first three.
const (
	StatusPending   = "pending"
	StatusQualified = "qualified"
	StatusRewarded  = "rewarded"
	StatusRevoked   = "revoked"
)

// Audit actions.
const (
	actClaimed    = "claimed"
	actQualified  = "qualified"
	actRewarded   = "rewarded"
	actRefereePay = "referee_paid"
	actRevoked    = "revoked"
	actFlagged    = "flagged"
	actUnflagged  = "unflagged"
)

// Refusal reasons for a claim. They are also the error codes.
const (
	ReasonSelf        = "self"
	ReasonAlready     = "already"
	ReasonUnknownCode = "unknown_code"
	ReasonDisabled    = "disabled"
	ReasonCapped      = "capped"
	ReasonNotNew      = "not_new"
)

// Config is what players see.
type Config struct {
	Enabled      bool `json:"enabled"`
	ReferrerCoin int  `json:"referrerCoins"`
	RefereeCoin  int  `json:"refereeCoins"`
	DailyCap     int  `json:"dailyCap"`
	LifetimeCap  int  `json:"lifetimeCap"`
}

// Limits are the largest values the server accepts.
type Limits struct {
	MaxCoins       int `json:"maxCoins"`
	MaxDailyCap    int `json:"maxDailyCap"`
	MaxLifetimeCap int `json:"maxLifetimeCap"`
}

// Settings is the staff view: the config plus the limits.
type Settings struct {
	Config
	Limits Limits `json:"limits"`
}

// DefaultConfig is used until an admin saves something. The app's demo uses the same numbers.
var DefaultConfig = Config{Enabled: true, ReferrerCoin: 40, RefereeCoin: 30, DailyCap: 5, LifetimeCap: 50}

var limits = Limits{MaxCoins: 1000, MaxDailyCap: 100, MaxLifetimeCap: 1000}

// Invitee is one row of the player's own list.
type Invitee struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	JoinedAt   int64  `json:"joinedAt"`
	RewardedAt *int64 `json:"rewardedAt,omitempty"`
}

// Summary is GET /v1/referrals/me.
type Summary struct {
	Code        string    `json:"code"`
	Invited     int       `json:"invited"`
	Qualified   int       `json:"qualified"`
	CoinsEarned int       `json:"coinsEarned"`
	LeftToday   int       `json:"leftToday"`
	LeftTotal   int       `json:"leftTotal"`
	Invitees    []Invitee `json:"invitees"`
	ReferredBy  *string   `json:"referredBy"`
}

// AdminReferral is one row of the staff list.
type AdminReferral struct {
	ID           int64      `json:"id"`
	ReferrerID   int64      `json:"referrerId"`
	ReferrerName *string    `json:"referrerName"`
	RefereeID    int64      `json:"refereeId"`
	RefereeName  *string    `json:"refereeName"`
	Status       string     `json:"status"`
	Flagged      bool       `json:"flagged"`
	FlagReason   *string    `json:"flagReason"`
	CoinsPaid    int        `json:"coinsPaid"`
	CreatedAt    time.Time  `json:"createdAt"`
	RewardedAt   *time.Time `json:"rewardedAt"`
}

// Stats are whole-program totals.
type Stats struct {
	Invited   int `json:"invited"`
	Qualified int `json:"qualified"`
	Rewarded  int `json:"rewarded"`
	Flagged   int `json:"flagged"`
	CoinsPaid int `json:"coinsPaid"`
}

type List struct {
	Referrals []AdminReferral `json:"referrals"`
	Stats     Stats           `json:"stats"`
	Total     int             `json:"total"`
	Page      int             `json:"page"`
}

func rawJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}
