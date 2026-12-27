package question

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/httpx"
)

// WeeklyBestDays is how many of a week's daily scores count: the best five of seven, so one missed
// day doesn't ruin a week. The app's weekly board uses the same rule (BEST_OF_DAYS).
const WeeklyBestDays = 5

// MinDaysForPrize is how many finished days a player needs in a week to be eligible for that week's
// prize. The app uses the same number (MIN_DAYS_FOR_PRIZE in app/src/lib/leaderboard.ts).
const MinDaysForPrize = 3

// Why a player isn't eligible for a prize. A player can have several at once.
const (
	ReasonNoName     = "no_name"      // hasn't set a display name, so isn't "signed up"
	ReasonNotAdult   = "not_adult"    // hasn't declared being 18 or older
	ReasonTooFewDays = "too_few_days" // fewer than MinDaysForPrize finished days that week
)

// PrizeReasons lists why a player can't win a week's prize, or nil when they can. It is the one
// definition of eligibility: the weekly board's badge and prize settlement both use it. Banned and
// deleted accounts never get this far: the weekly board leaves them out.
func PrizeReasons(name string, adult bool, daysPlayed int) []string {
	var out []string
	if strings.TrimSpace(name) == "" {
		out = append(out, ReasonNoName)
	}
	if !adult {
		out = append(out, ReasonNotAdult)
	}
	if daysPlayed < MinDaysForPrize {
		out = append(out, ReasonTooFewDays)
	}
	return out
}

// WeekEntry is one line of the weekly leaderboard.
type WeekEntry struct {
	Rank       int    `json:"rank"`
	Name       string `json:"name"`
	Score      int    `json:"score"`      // the sum of the best WeeklyBestDays daily scores
	Correct    int    `json:"correct"`    // right answers on those same days
	TotalMs    int    `json:"totalMs"`    // time taken on those same days; breaks ties
	DaysPlayed int    `json:"daysPlayed"` // finished days in the week, whether or not they counted
	Me         bool   `json:"me,omitempty"`
	// PrizeEligible says whether the player meets the prize rules for this week. It is only filled in
	// for staff and for the player's own line, so players can't read each other's age declaration.
	PrizeEligible *bool `json:"prizeEligible,omitempty"`
}

type WeekBoard struct {
	WeekStart string      `json:"weekStart"` // the Monday
	WeekEnd   string      `json:"weekEnd"`   // the Sunday
	Final     bool        `json:"final"`     // the week is over, so the standings won't change
	Players   int         `json:"players"`   // players with at least one finished day, and counted
	Top       []WeekEntry `json:"top"`
	Me        *WeekEntry  `json:"me"` // nil until the player has finished a day that week
}

var weeklyBestSQL = strconv.Itoa(WeeklyBestDays)

// weekTotalsSQL turns a week's finished, clean attempts into one row per player: columns are user_id,
// score, correct, total_ms and days. $1 is the Monday. Each player's attempts are ordered best score
// first (then fastest, then earliest) and only the first WeeklyBestDays count towards the totals.
func weekTotals(extra string) string {
	return `
	SELECT user_id, sum(score) FILTER (WHERE n <= ` + weeklyBestSQL + `) AS score,
		sum(correct) FILTER (WHERE n <= ` + weeklyBestSQL + `) AS correct,
		sum(total_ms) FILTER (WHERE n <= ` + weeklyBestSQL + `) AS total_ms,
		count(*) AS days
	FROM (
		SELECT a.user_id, a.score, a.correct, a.total_ms,
			row_number() OVER (PARTITION BY a.user_id ORDER BY a.score DESC, a.total_ms ASC, a.day) AS n
		FROM daily_attempts a JOIN users u ON u.id = a.user_id
		WHERE a.day BETWEEN $1::text::date AND $1::text::date + 6
			AND a.finished_at IS NOT NULL AND NOT a.flagged AND u.status = 'active'` + extra + `
	) ranked
	GROUP BY user_id`
}

var weekTotalsSQL = weekTotals("")

// weekTotalsForSQL is weekTotalsSQL for a chosen set of players: $2 is their user ids.
var weekTotalsForSQL = weekTotals(" AND a.user_id = ANY($2::bigint[])")

// WeeklyLeaderboard ranks a Monday-to-Sunday week by each player's best WeeklyBestDays daily scores
// added together, then by the time those days took. week may be any day of the wanted week (empty
// means this week). Like the daily board, flagged attempts are left out and a flagged player still
// sees a rank, worked out from their own full record, so the flag isn't given away.
func (s *Service) WeeklyLeaderboard(ctx context.Context, userID int64, week string) (*WeekBoard, error) {
	return s.WeeklyLeaderboardAs(ctx, userID, week, false)
}

// WeeklyLeaderboardAs is WeeklyLeaderboard, and when staff is true every line also says whether that
// player is eligible for the week's prize.
func (s *Service) WeeklyLeaderboardAs(ctx context.Context, userID int64, week string, staff bool) (*WeekBoard, error) {
	start, end, err := s.weekRange(week)
	if err != nil {
		return nil, err
	}
	b := &WeekBoard{WeekStart: start, WeekEnd: end, Final: end < s.Today(), Top: []WeekEntry{}}

	rows, err := s.pool.Query(ctx, `SELECT rank() OVER (ORDER BY t.score DESC, t.total_ms ASC),
			t.user_id, u.display_name, u.adult, t.score, t.correct, t.total_ms, t.days
		FROM (`+weekTotalsSQL+`) t JOIN users u ON u.id = t.user_id
		ORDER BY 1, t.user_id LIMIT $2`, start, boardSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var e WeekEntry
		var id int64
		var adult bool
		if err := rows.Scan(&e.Rank, &id, &e.Name, &adult, &e.Score, &e.Correct, &e.TotalMs, &e.DaysPlayed); err != nil {
			return nil, err
		}
		e.Me = id == userID
		if staff || e.Me {
			ok := PrizeReasons(e.Name, adult, e.DaysPlayed) == nil
			e.PrizeEligible = &ok
		}
		b.Top = append(b.Top, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM (`+weekTotalsSQL+`) t`, start).Scan(&b.Players); err != nil {
		return nil, err
	}

	// The caller's own line counts every finished day they have, flagged or not.
	var me WeekEntry
	var days int
	var myAdult bool
	err = s.pool.QueryRow(ctx, `SELECT coalesce(sum(score) FILTER (WHERE n <= `+weeklyBestSQL+`), 0),
			coalesce(sum(correct) FILTER (WHERE n <= `+weeklyBestSQL+`), 0),
			coalesce(sum(total_ms) FILTER (WHERE n <= `+weeklyBestSQL+`), 0), count(*), coalesce(max(name), ''),
			coalesce(bool_or(adult), false)
		FROM (SELECT a.score, a.correct, a.total_ms, u.display_name AS name, u.adult AS adult,
				row_number() OVER (ORDER BY a.score DESC, a.total_ms ASC, a.day) AS n
			FROM daily_attempts a JOIN users u ON u.id = a.user_id
			WHERE a.user_id = $2 AND a.day BETWEEN $1::text::date AND $1::text::date + 6
				AND a.finished_at IS NOT NULL) mine`, start, userID).
		Scan(&me.Score, &me.Correct, &me.TotalMs, &days, &me.Name, &myAdult)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if err == nil && days > 0 {
		if err := s.pool.QueryRow(ctx, `SELECT 1 + count(*) FROM (`+weekTotalsSQL+`) t
			WHERE t.user_id <> $2 AND (t.score > $3 OR (t.score = $3 AND t.total_ms < $4))`,
			start, userID, me.Score, me.TotalMs).Scan(&me.Rank); err != nil {
			return nil, err
		}
		me.DaysPlayed, me.Me = days, true
		ok := PrizeReasons(me.Name, myAdult, days) == nil
		me.PrizeEligible = &ok
		b.Me = &me
	}
	return b, nil
}

// weekRange validates week (any day of the wanted week; empty means this week) and returns its Monday
// and Sunday. A week that hasn't started, or is before 2020, is refused.
func (s *Service) weekRange(week string) (start, end string, err error) {
	today := s.Today()
	if week == "" {
		week = today
	}
	if err := parseDay(week); err != nil {
		return "", "", httpx.BadRequest("week_invalid", "week must be a date, YYYY-MM-DD")
	}
	start = mondayOf(week)
	if start > today {
		return "", "", httpx.BadRequest("week_invalid", "that week hasn't started")
	}
	if start < "2020-01-01" {
		return "", "", httpx.BadRequest("week_invalid", "that week is too far back")
	}
	return start, addDays(start, 6), nil
}

// Standing is one player's place in a week, with what prize settlement needs and the public board
// leaves out: the user id, the age declaration and every player rather than the top fifty.
type Standing struct {
	UserID     int64
	Rank       int // tied players (same score and time) share a rank
	Name       string
	Adult      bool
	Score      int
	Correct    int
	TotalMs    int
	DaysPlayed int
}

// WeekStandings ranks every counted player of a week, best first. Players with the same rank are
// listed by account (earliest first), which is how prizes break a dead heat. Flagged attempts and
// banned or deleted players are left out, exactly as on the public board. It returns the week's Monday
// and Sunday too, and whether the week is over.
func (s *Service) WeekStandings(ctx context.Context, week string) (st []Standing, start, end string, final bool, err error) {
	start, end, err = s.weekRange(week)
	if err != nil {
		return nil, "", "", false, err
	}
	rows, err := s.pool.Query(ctx, `SELECT rank() OVER (ORDER BY t.score DESC, t.total_ms ASC),
			t.user_id, u.display_name, u.adult, t.score, t.correct, t.total_ms, t.days
		FROM (`+weekTotalsSQL+`) t JOIN users u ON u.id = t.user_id
		ORDER BY 1, t.user_id`, start)
	if err != nil {
		return nil, "", "", false, err
	}
	defer rows.Close()
	for rows.Next() {
		var x Standing
		if err := rows.Scan(&x.Rank, &x.UserID, &x.Name, &x.Adult, &x.Score, &x.Correct, &x.TotalMs, &x.DaysPlayed); err != nil {
			return nil, "", "", false, err
		}
		st = append(st, x)
	}
	return st, start, end, end < s.Today(), rows.Err()
}

// MondayOf and AddDays are the week arithmetic, for packages that settle or list weeks.
func MondayOf(day string) string { return mondayOf(day) }

func AddDays(day string, n int) string { return addDays(day, n) }

// mondayOf returns the Monday of the week containing day (YYYY-MM-DD, already validated).
func mondayOf(day string) string {
	t, _ := time.Parse(time.DateOnly, day)
	return t.AddDate(0, 0, -((int(t.Weekday()) + 6) % 7)).Format(time.DateOnly)
}

func addDays(day string, n int) string {
	t, _ := time.Parse(time.DateOnly, day)
	return t.AddDate(0, 0, n).Format(time.DateOnly)
}

// Board periods, as the league board asks for them.
const (
	PeriodWeek     = "week"     // Monday to now
	PeriodToday    = "today"    // today's Daily Challenge only
	PeriodLastWeek = "lastWeek" // the last full week
)

// BoardFor ranks only the given players, by the same rules as the weekly board: the best WeeklyBestDays
// of the week's daily scores added together (or today's score alone), then the time taken. Players with
// nothing counted in the period are left out, and so are flagged attempts and banned or deleted players.
// Tied players share a rank and are listed by user id. The period must be PeriodWeek, PeriodToday or
// PeriodLastWeek.
func (s *Service) BoardFor(ctx context.Context, period string, ids []int64) ([]Standing, error) {
	if len(ids) == 0 {
		return []Standing{}, nil
	}
	var rows pgx.Rows
	var err error
	switch period {
	case PeriodToday:
		rows, err = s.pool.Query(ctx, `SELECT rank() OVER (ORDER BY a.score DESC, a.total_ms ASC),
				a.user_id, u.display_name, u.adult, a.score, a.correct, a.total_ms, 1
			FROM daily_attempts a JOIN users u ON u.id = a.user_id
			WHERE a.day = $1::text::date AND a.finished_at IS NOT NULL AND NOT a.flagged AND u.status = 'active'
				AND a.user_id = ANY($2::bigint[])
			ORDER BY 1, a.user_id`, s.Today(), ids)
	case PeriodWeek, PeriodLastWeek:
		start := mondayOf(s.Today())
		if period == PeriodLastWeek {
			start = addDays(start, -7)
		}
		rows, err = s.pool.Query(ctx, `SELECT rank() OVER (ORDER BY t.score DESC, t.total_ms ASC),
				t.user_id, u.display_name, u.adult, t.score, t.correct, t.total_ms, t.days
			FROM (`+weekTotalsForSQL+`) t JOIN users u ON u.id = t.user_id
			ORDER BY 1, t.user_id`, start, ids)
	default:
		return nil, httpx.BadRequest("period_invalid", "period must be week, today or lastWeek")
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Standing{}
	for rows.Next() {
		var x Standing
		if err := rows.Scan(&x.Rank, &x.UserID, &x.Name, &x.Adult, &x.Score, &x.Correct, &x.TotalMs, &x.DaysPlayed); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
