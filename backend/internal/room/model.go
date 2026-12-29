// Package room runs the Live Room: real multiplayer where up to 200 players answer the same questions at
// the same time over a WebSocket. The server is the referee: it issues the room code, picks the
// questions, runs the phase clock, scores every answer, hides other players' picks until the reveal,
// decides the ranks and pays. Open rooms live in memory, so a restart
// ends every game; a started game is saved when it ends (history.go).
package room

import (
	"time"

	"laynot/backend/internal/question"
)

// Rules (app/src/lib/live.ts is the reference).
const (
	QuestionMs = 15000
	RevealMs   = 3000

	MaxPlayers = 200
	MinPlayers = 2
	// DefaultMaxPlayers is the largest room until an admin saves a size. Raising MaxPlayers doesn't change it.
	DefaultMaxPlayers = 50

	// How many questions a game has: what an admin may set, and what it is until one does. 20 take under 7 minutes.
	DefaultQuestions = 7
	MinQuestions     = 3
	MaxQuestions     = 20

	// MaxHosting is how many open rooms one player can host at a time.
	MaxHosting = 3

	// How long a start countdown may be, in seconds.
	MinCountdown = 10
	MaxCountdown = 600

	// FinalLinger is how long a finished room stays open, so players can read the result.
	FinalLinger = 2 * time.Minute
	// LobbyIdle is how long a lobby may sit with nothing happening.
	LobbyIdle = 30 * time.Minute
	// ClosedMemory is how long a closed room's code remembers why it closed.
	ClosedMemory = 10 * time.Minute

	// LatencyAllowanceMs is how much network delay a phone may claim on an answer.
	LatencyAllowanceMs = 3000
	// LateAnswerMs is how long after a question's time a missing answer is waited for. The phones' timers
	// still end at QuestionMs: only an answer tapped by then counts.
	LateAnswerMs = 2000

	CoinsPerCorrect = 5
	WinBonus        = 25

	// PingEvery is how often the server pings an idle socket, to notice a silently dead one.
	PingEvery = 20 * time.Second

	maxNameRunes = 24

	kindCoins = "room"
)

// Phases.
const (
	PhaseLobby    = "lobby"
	PhaseQuestion = "question"
	PhaseReveal   = "reveal"
	PhaseFinal    = "final"
)

// Why a room closed.
const (
	CloseHostLeft = "host_left"
	CloseAdmin    = "admin"
	CloseExpired  = "expired"
	// CloseReplaced is told to one connection only: the same player joined on another phone. The room stays open.
	CloseReplaced = "replaced"
)

// Refusal codes. The first five end the connection; the rest leave the game going.
const (
	ErrNotFound        = "room_not_found"
	ErrFull            = "room_full"
	ErrStarted         = "room_started"
	ErrKicked          = "kicked"
	ErrUnauthorized    = "unauthorized"
	ErrNotHost         = "not_host"
	ErrNeedPlayers     = "need_players"
	ErrBadAnswer       = "bad_answer"
	ErrAlreadyAnswered = "already_answered"
	ErrTooLate         = "too_late"
	ErrBadMessage      = "bad_message"
)

// Question is one question of a game and the order its choices are shown in. It carries its own content, so
// a phone can show a question it wasn't built with, and an edit doesn't change a room that is already open.
type Question struct {
	ID         string                `json:"id"`
	Order      []int                 `json:"order"`
	Category   string                `json:"category"`
	Difficulty string                `json:"difficulty"`
	Text       question.Localized    `json:"text"`
	Choices    [4]question.Localized `json:"choices"`
	Fact       question.Localized    `json:"fact"`
	Picture    string                `json:"picture,omitempty"`
}

type PlayerView struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Host      bool   `json:"host"`
	Connected bool   `json:"connected"`
	Answered  bool   `json:"answered"`
}

// PlayersMessage says who in the player list changed, to a phone that joined with roster. Left is applied
// first: a player may leave and come back between two ticks.
type PlayersMessage struct {
	Type string       `json:"type"`
	Set  []PlayerView `json:"set"`
	Left []string     `json:"left"`
}

type YourAnswer struct {
	Pick   *int `json:"pick"`
	Points *int `json:"points"`
}

type Standing struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Score   int    `json:"score"`
	Correct int    `json:"correct"`
	Rank    int    `json:"rank"`
}

// Snapshot is the whole room as one player sees it. Snapshots are whole, never deltas.
type Snapshot struct {
	Type       string `json:"type"`
	Code       string `json:"code"`
	GameID     string `json:"gameId"`
	You        string `json:"you"`
	HostID     string `json:"hostId"`
	MaxPlayers int    `json:"maxPlayers"`
	Phase      string `json:"phase"`
	// Topic is what the host chose, if anything. Only the host is told which pool.
	Topic           *question.LiveTopic `json:"topic,omitempty"`
	Index           int                 `json:"index"`
	Total           int                 `json:"total"`
	Question        *Question           `json:"question"`
	StartedAtServer int64               `json:"startedAtServer"`
	EndsAtServer    *int64              `json:"endsAtServer"`
	// StartsAtServer is when the lobby's countdown starts the game. Null when none is set. A separate field, because
	// older apps expect no endsAtServer in the lobby. Its presence tells an app that this server knows
	// countdown and ping.
	StartsAtServer *int64        `json:"startsAtServer"`
	ServerNow      int64         `json:"serverNow"`
	Players        []PlayerView  `json:"players"`
	Yours          []*YourAnswer `json:"yours"`
	Standings      []Standing    `json:"standings"`
	Picks          []int         `json:"picks"`
	Coins          *int          `json:"coins"`
}

type Info struct {
	Code       string `json:"code"`
	HostName   string `json:"hostName"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
	Phase      string `json:"phase"`
}

// --- Staff -----------------------------------------------------------------------------------

type AdminRoom struct {
	ID         string     `json:"id"`
	Code       string     `json:"code"`
	HostID     int64      `json:"hostId"`
	HostName   *string    `json:"hostName"`
	Phase      string     `json:"phase"`
	Index      int        `json:"index"`
	Total      int        `json:"total"`
	Players    int        `json:"players"`
	MaxPlayers int        `json:"maxPlayers"`
	CreatedAt  time.Time  `json:"createdAt"`
	StartedAt  *time.Time `json:"startedAt"`
}

type AdminPlayer struct {
	UserID    int64   `json:"userId"`
	Name      *string `json:"name"`
	Host      bool    `json:"host"`
	Connected bool    `json:"connected"`
	Score     *int    `json:"score"`
	Correct   *int    `json:"correct"`
}

type AdminDetail struct {
	Room    AdminRoom     `json:"room"`
	Players []AdminPlayer `json:"players"`
}
