// Package duel runs async friend duels: five questions chosen by the server, played by two players at
// different times. The server is the referee: it scores each turn, hides the opponent's answers until you
// have played, decides the outcome and pays once.
package duel

import (
	"time"

	"laynot/backend/internal/scoring"
)

const (
	// lockKey serialises every duel state change (create, join, turn, claim, void), so a duel can't be
	// taken twice, paid twice or voided while it is being claimed. Other advisory locks: 7301955
	// migrations, 7301956 question create, 7301957 schedule, 7301958 prizes, 7301959 referrals,
	// 7301960 friends and leagues.
	lockKey = 7_301_961

	Questions = 5
	// ExpiresAfter is how long an unfinished duel stays playable.
	ExpiresAfter = 48 * time.Hour
	// MaxActive is how many unfinished duels one player can have started at once.
	MaxActive = 20

	// Coins paid when a player claims (DUEL_COINS in the app).
	CoinsWin, CoinsDraw, CoinsLoss = 30, 15, 5

	// maxTurnMs bounds the time a phone may report for an answer.
	maxTurnMs = 3_600_000 // an hour: more is not a time, it is a bad request

	maxNote = 500
	listMax = 100

	kindCoins = "duel"
	kindVoid  = "duel_void"
)

// Marks.
const (
	MarkCorrect = scoring.Correct
	MarkWrong   = scoring.Wrong
	MarkTimeout = scoring.Timeout
)

// Statuses, for a player and for staff.
const (
	StatusYourTurn = "yourTurn"
	StatusWaiting  = "waiting"
	StatusFinished = "finished"
	StatusExpired  = "expired"
)

// Audit actions.
const (
	actCreated = "created"
	actJoined  = "joined"
	actPlayed  = "played"
	actClaimed = "claimed"
	actVoided  = "voided"
)

// Points is the score of one answer; see scoring.Points.
func Points(pick *int, ms int) (mark string, points int) { return scoring.Points(pick, ms) }

// Coins is what a duel pays a player: for a win, a draw or a loss.
func Coins(mine, theirs int) int {
	switch {
	case mine > theirs:
		return CoinsWin
	case mine == theirs:
		return CoinsDraw
	}
	return CoinsLoss
}

// Turn is one answer as stored.
type Turn struct {
	Pick   *int   `json:"pick"`
	Ms     int    `json:"ms"`
	Mark   string `json:"mark"`
	Points int    `json:"points"`
}

// Answer is one answer as a player sees it.
type Answer struct {
	Mark   string `json:"mark"`
	Points int    `json:"points"`
	Pick   *int   `json:"pick"`
}

type Opponent struct {
	Kind string `json:"kind"` // friend | player | open
	ID   string `json:"id,omitempty"`
	Name string `json:"name,omitempty"`
}

type Share struct {
	Kind string `json:"kind"`
	Code string `json:"code"`
}

// Duel is the player's view (ApiDuel).
type Duel struct {
	ID        string   `json:"id"`
	Questions []string `json:"questions"`
	Category  string   `json:"category"`
	Level     string   `json:"level"`
	Role      string   `json:"role"`
	Opponent  Opponent `json:"opponent"`
	Status    string   `json:"status"`
	CreatedAt int64    `json:"createdAt"`
	UpdatedAt int64    `json:"updatedAt"`
	ExpiresAt int64    `json:"expiresAt"`
	Mine      []Answer `json:"mine,omitempty"`
	Theirs    []Answer `json:"theirs,omitempty"`
	Claimed   bool     `json:"claimed"`
	Coins     int      `json:"coins"`
	Share     *Share   `json:"share"`
}

// --- Staff -----------------------------------------------------------------------------------

type AdminDuel struct {
	ID              string     `json:"id"`
	Category        string     `json:"category"`
	Level           string     `json:"level"`
	Status          string     `json:"status"` // open | waiting | finished | expired | voided
	ChallengerID    int64      `json:"challengerId"`
	ChallengerName  *string    `json:"challengerName"`
	OpponentID      *int64     `json:"opponentId"`
	OpponentName    *string    `json:"opponentName"`
	ChallengerScore *int       `json:"challengerScore"`
	OpponentScore   *int       `json:"opponentScore"`
	WinnerID        *int64     `json:"winnerId"`
	CreatedAt       time.Time  `json:"createdAt"`
	FinishedAt      *time.Time `json:"finishedAt"`
}

type AdminAnswer struct {
	Mark   string `json:"mark"`
	Points int    `json:"points"`
}

type AdminDetail struct {
	Duel              AdminDuel     `json:"duel"`
	Questions         []string      `json:"questions"`
	ChallengerAnswers []AdminAnswer `json:"challengerAnswers"`
	OpponentAnswers   []AdminAnswer `json:"opponentAnswers"`
	VoidNote          *string       `json:"voidNote"`
}

type AdminList struct {
	Duels []AdminDuel `json:"duels"`
	Total int         `json:"total"`
	Page  int         `json:"page"`
}
