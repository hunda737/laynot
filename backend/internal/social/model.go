// Package social runs friends and private leagues. A player is shown to other players by their code (the
// same string as their referral code), never by user id. A league's board reuses the weekly board's rules.
package social

import "time"

const (
	// lockKey serialises friend and league changes, so a cap can't be beaten by two requests at once.
	// Other advisory locks: 7301955 migrations, 7301956 question create, 7301957 schedule, 7301958 prizes,
	// 7301959 referrals.
	lockKey = 7_301_960

	// MaxFriends is the most friends one player can have (FRIENDS_MAX in the app).
	MaxFriends = 50
	// MaxMembers is the most players in one league.
	MaxMembers = 50
	// MaxOwned is the most open leagues one player can own, so leagues can't be made in bulk.
	MaxOwned = 10

	nameMin, nameMax = 2, 24
	maxNote          = 500

	// FriendsLeague is the id of the league made of the caller's friends and the caller. It has no record.
	FriendsLeague = "friends"
)

type Friend struct {
	ID   string `json:"id"` // the friend's code
	Name string `json:"name"`
	City string `json:"city"`
}

type FriendsSummary struct {
	Code    string   `json:"code"`
	Friends []Friend `json:"friends"`
}

type League struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Invite      string `json:"invite"`
	Owner       bool   `json:"owner"`
	MemberCount int    `json:"memberCount"`
	JoinedAt    int64  `json:"joinedAt"`
}

type Member struct {
	ID    string `json:"id"` // the member's code
	Name  string `json:"name"`
	City  string `json:"city"`
	You   bool   `json:"you"`
	Owner bool   `json:"owner"`
}

type LeagueDetail struct {
	League  League   `json:"league"`
	Members []Member `json:"members"`
}

type JoinResult struct {
	OK      bool   `json:"ok"`
	League  League `json:"league"`
	Already bool   `json:"already"`
}

type BoardRow struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	City       string `json:"city"`
	Score      int    `json:"score"`
	DaysPlayed int    `json:"daysPlayed"`
	Rank       int    `json:"rank"`
	Me         bool   `json:"me"`
}

// --- Staff -----------------------------------------------------------------------------------

type AdminLeague struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	OwnerID     int64      `json:"ownerId"`
	OwnerName   *string    `json:"ownerName"`
	MemberCount int        `json:"memberCount"`
	Status      string     `json:"status"` // open | closed
	CreatedAt   time.Time  `json:"createdAt"`
	ClosedAt    *time.Time `json:"closedAt"`
}

type AdminMember struct {
	UserID   int64     `json:"userId"`
	Name     *string   `json:"name"`
	Role     string    `json:"role"` // owner | member
	JoinedAt time.Time `json:"joinedAt"`
}

type AdminDetail struct {
	League  AdminLeague   `json:"league"`
	Members []AdminMember `json:"members"`
}

type AdminList struct {
	Leagues []AdminLeague `json:"leagues"`
	Total   int           `json:"total"`
	Page    int           `json:"page"`
}

// Audit actions.
const (
	actCreated      = "created"
	actJoined       = "joined"
	actLeft         = "left"
	actRemoved      = "removed"
	actOwnerChanged = "owner_changed"
	actClosed       = "closed"
)
