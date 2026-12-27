package room

import (
	"sort"
	"strings"
)

// AnswerMs is the time to score an answer with. A phone reports how long it took (clientMs), but a
// modified client could claim 0 ms, so the server trusts it only within LatencyAllowanceMs before the
// moment it received the answer, and never later than that moment. The result is within 0..QuestionMs.
func AnswerMs(clientMs, serverElapsedMs int) int {
	hi := min(max(serverElapsedMs, 0), QuestionMs)
	lo := max(0, hi-LatencyAllowanceMs)
	return min(max(clientMs, lo), hi)
}

// Score is one player's running total, the input to ranking.
type Score struct {
	ID      string
	Name    string
	Points  int
	Correct int
}

// Rank orders players by total points, highest first. Equal totals share a rank (1, 1, 3) and are listed
// by name, then id, so every phone and the server agree.
func Rank(in []Score) []Standing {
	rows := append([]Score(nil), in...)
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.Points != b.Points {
			return a.Points > b.Points
		}
		if an, bn := strings.ToLower(a.Name), strings.ToLower(b.Name); an != bn {
			return an < bn
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.ID < b.ID
	})
	out := make([]Standing, len(rows))
	rank := 0
	for i, r := range rows {
		if i == 0 || r.Points != rows[i-1].Points {
			rank = i + 1
		}
		out[i] = Standing{ID: r.ID, Name: r.Name, Score: r.Points, Correct: r.Correct, Rank: rank}
	}
	return out
}

// Coins is what a game pays a player: 5 per right answer, plus 25 for first place (a tie for first pays
// the bonus to each).
func Coins(correct, rank int) int {
	c := correct * CoinsPerCorrect
	if rank == 1 {
		c += WinBonus
	}
	return c
}

// Picks is the share of the room (percent, rounded) that picked each of the four choices. picks holds one
// entry per player who answered, the choice index they picked; players is everyone in the room.
func Picks(picks []int, players int) []int {
	counts := [4]int{}
	for _, p := range picks {
		if p >= 0 && p < 4 {
			counts[p]++
		}
	}
	total := max(players, 1)
	out := make([]int, 4)
	for i, c := range counts {
		out[i] = (100*c + total/2) / total // rounds half up, like Math.round
	}
	return out
}
