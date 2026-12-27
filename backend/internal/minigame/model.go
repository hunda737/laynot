// Package minigame holds the earn and spend rules of the five daily mini-games on the server, so the
// phone can't mint coins or lives. Coins and lives go through the wallet and its ledger.
//
// The puzzles, their answers and the daily rotation live only in the app bundle, so the server can't
// recompute a result. It accepts the phone's claim and bounds it: only points a game can really score,
// one result per game per day, a fixed payout for a solve, the daily points cap, and a cap on paid
// practice wins. See the README's Known limits.
package minigame

import (
	"slices"
	"strings"

	"laynot/backend/internal/wallet"
)

// Starting values to tune. Each mirrors the app unless it says otherwise.
const (
	// DailySolveCoins is paid for each daily game solved (DAILY_SOLVE_COINS, app/src/lib/games/common.ts).
	// A fail pays nothing. With one result per game per day that is at most 75 coins a day.
	DailySolveCoins = 15

	// PracticeReward is paid for a practice win (PRACTICE_REWARD, app/src/lib/games/common.ts).
	PracticeReward = 10

	// PointsCap is how many mini-game points count towards a day (GAMES_DAILY_CAP, common.ts), across
	// all games together. Raw points are stored; the cap is applied when they are added up.
	PointsCap = 400

	// PracticePaidWinsPerDay is NOT in the app, where practice can be replayed for coins without limit.
	// It is the most paid practice wins a player gets in a day; further wins still refund the life.
	PracticePaidWinsPerDay = 10
)

// Game is one mini-game's rules. The ids are the app's GameId (app/src/lib/games/common.ts). "Fidel" is
// the Amharic Wordle, wordle-am: the app has no separate game by that name.
type Game struct {
	ID        string
	MaxPoints int
	// Spends are the things coins can buy during a game, and their price. They mirror the *_COST
	// constants in app/src/lib/games/{blitz,groups,player,wordle}.ts.
	Spends map[string]int

	// solvedPoints lists the points a solved game can score. Blitz scores in steps of 10 instead.
	solvedPoints []int
	// minSolved is the least a solved Blitz can score (10 right answers at 10 points each).
	minSolved int
}

// Games lists the mini-games in the app's order.
var Games = []Game{
	// blitz.ts: 10 points a right answer times a combo multiplier of 1 to 3; solved is 10 or more right.
	// A 20-statement daily run scores at most 5×10 + 5×20 + 10×30 = 450, and unsolved runs keep their points.
	{ID: "blitz", MaxPoints: 450, Spends: map[string]int{"time": 20, "skip": 15}, minSolved: 100},
	// groups.ts: solved scores 100 - 20 per mistake (4 mistakes at most, with the ad's extra one); a fail 0.
	{ID: "groups", MaxPoints: 100, Spends: map[string]int{"hint": 40}, solvedPoints: []int{20, 40, 60, 80, 100}},
	// player.ts: solved at step s scores max(10, 60 - 10s); a fail 0.
	{ID: "player", MaxPoints: 60, Spends: map[string]int{"choices": 25}, solvedPoints: []int{10, 20, 30, 40, 50, 60}},
	// wordle.ts: solved on guess n scores max(20, 120 - 20(n-1)); a fail 0. English and Amharic are two games.
	{ID: "wordle-en", MaxPoints: 120, Spends: map[string]int{"hint": 30}, solvedPoints: []int{20, 40, 60, 80, 100, 120}},
	{ID: "wordle-am", MaxPoints: 120, Spends: map[string]int{"hint": 30}, solvedPoints: []int{20, 40, 60, 80, 100, 120}},
}

// Lookup returns the game with that id.
func Lookup(id string) (Game, bool) {
	for _, g := range Games {
		if g.ID == id {
			return g, true
		}
	}
	return Game{}, false
}

// ValidResult says whether a claimed result is one the game can produce. It can't tell a true result from
// a made-up one that is possible; it only rules out the impossible.
func (g Game) ValidResult(points int, solved bool) bool {
	if points < 0 || points > g.MaxPoints {
		return false
	}
	if g.ID == "blitz" {
		return points%10 == 0 && (!solved || points >= g.minSolved)
	}
	if !solved {
		return points == 0
	}
	return slices.Contains(g.solvedPoints, points)
}

// spendKind is the ledger kind of a spend: game_blitz_skip, game_wordle_en_hint.
func spendKind(game, kind string) string {
	return "game_" + strings.ReplaceAll(game, "-", "_") + "_" + kind
}

// Ledger kinds for the other movements.
const (
	kindDaily    = "game_daily"
	kindStake    = "game_practice_stake"
	kindRefund   = "game_practice_refund"
	kindPracWin  = "game_practice_win"
	maxRequestID = 64
)

// Counted works out how many of each result's points count under PointsCap, taking them in the order
// they arrived: the first results fill the cap and a later one may count only in part or not at all.
func Counted(points []int) []int {
	out := make([]int, len(points))
	left := PointsCap
	for i, p := range points {
		out[i] = min(p, left)
		left -= out[i]
	}
	return out
}

// --- What the API returns --------------------------------------------------------------------

// GameState is one game on today's state.
type GameState struct {
	ID        string         `json:"id"`
	MaxPoints int            `json:"maxPoints"`
	Costs     map[string]int `json:"costs"`
	Played    bool           `json:"played"`
	Solved    bool           `json:"solved"`
	Points    int            `json:"points"`  // raw points of today's result
	Counted   int            `json:"counted"` // how many of them count under the daily cap
	Coins     int            `json:"coins"`   // paid for today's result
}

type PracticeState struct {
	WinsPaidToday int `json:"winsPaidToday"`
	WinsPaidMax   int `json:"winsPaidMax"`
	Reward        int `json:"reward"`
}

// State is today's progress, so the app can draw the games without guessing.
type State struct {
	Day           string        `json:"day"`
	PointsCap     int           `json:"pointsCap"`
	PointsToday   int           `json:"pointsToday"` // counted points
	PointsLeft    int           `json:"pointsLeft"`
	CoinsPerSolve int           `json:"coinsPerSolve"`
	Games         []GameState   `json:"games"`
	Practice      PracticeState `json:"practice"`
	Wallet        wallet.View   `json:"wallet"`
}

// SpendResult answers a spend. Applied is false when the same request was already charged.
type SpendResult struct {
	Applied bool        `json:"applied"`
	Wallet  wallet.View `json:"wallet"`
}

// ResultView answers a daily result. Replayed is true when the game already had a result today: the
// stored one is returned and nothing is paid again.
type ResultView struct {
	Game        string      `json:"game"`
	Day         string      `json:"day"`
	Points      int         `json:"points"`
	Solved      bool        `json:"solved"`
	Coins       int         `json:"coins"`
	Counted     int         `json:"counted"`
	PointsToday int         `json:"pointsToday"`
	Replayed    bool        `json:"replayed"`
	Wallet      wallet.View `json:"wallet"`
}

// Practice answers starting or finishing a practice game.
type Practice struct {
	PracticeID int64       `json:"practiceId"`
	Game       string      `json:"game"`
	Status     string      `json:"status"` // open, won, lost
	Coins      int         `json:"coins"`
	Capped     bool        `json:"capped"` // a win past the daily cap: the life came back, no coins
	Wallet     wallet.View `json:"wallet"`
}
