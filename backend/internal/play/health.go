package play

import (
	"context"

	"laynot/backend/internal/question"
)

// Starting values to tune with real data.
const (
	RunwayTargetDays = 14 // refill a category and level when heavy players have less than this left
	HealthWindowDays = 14 // how far back "heavy players" are looked for
	ReuseTargetDays  = 90 // the wanted gap before a question is in a daily set again
)

var servableHealth = question.ServableSQL("$1", "$2", "$3")

// HealthCell is one level of one category.
type HealthCell struct {
	Level            string   `json:"level"`
	Servable         int      `json:"servable"`
	ActivePlayers    int      `json:"activePlayers"`    // answered in this category within the window
	AnswersPerDayP90 float64  `json:"answersPerDayP90"` // what a heavy player (90th percentile) gets through in a day
	UnseenP10        *float64 `json:"unseenP10"`        // what the heaviest 10% of players have left unseen
	RunwayDays       *float64 `json:"runwayDays"`       // unseenP10 / answersPerDayP90
	Status           string   `json:"status"`           // ok | low | empty | nodata
}

type CategoryHealth struct {
	ID       string             `json:"id"`
	Name     question.Localized `json:"name"`
	Playable bool               `json:"playable"`
	Hidden   bool               `json:"hidden"`
	Servable int                `json:"servable"`
	Levels   []HealthCell       `json:"levels"`
}

// DailyHealth is the daily reserve for one level: how many days of sets it can fill.
type DailyHealth struct {
	Level   string  `json:"level"`
	Reserve int     `json:"reserve"`
	PerDay  int     `json:"perDay"`
	Days    float64 `json:"days"` // reserve / perDay: also the gap before a question must repeat
	Status  string  `json:"status"`
}

type Health struct {
	RunwayTargetDays int              `json:"runwayTargetDays"`
	ReuseTargetDays  int              `json:"reuseTargetDays"`
	WindowDays       int              `json:"windowDays"`
	Categories       []CategoryHealth `json:"categories"`
	Daily            []DailyHealth    `json:"daily"`
}

// PoolHealth says where questions are running out. Use the 90th-percentile player, not the average,
// because the heaviest players run out first: for each category and level it takes the most a heavy
// player answers in a day and the fewest unseen questions the heaviest 10% have left, and divides.
func (s *Service) PoolHealth(ctx context.Context) (*Health, error) {
	now, today := s.now(), s.wallet.Today()
	type key struct{ cat, level string }

	servable := map[key]int{}
	rows, err := s.pool.Query(ctx, `SELECT q.category_id, `+question.LevelSQL+`, count(DISTINCT coalesce(q.group_id, q.id))
		FROM questions q WHERE `+servableHealth+` GROUP BY 1, 2`, now, today, ReleaseDays)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var k key
		var n int
		if err := rows.Scan(&k.cat, &k.level, &n); err != nil {
			rows.Close()
			return nil, err
		}
		servable[k] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	perDay, active := map[key]float64{}, map[key]int{}
	rows, err = s.pool.Query(ctx, `SELECT category_id, lvl, percentile_cont(0.9) WITHIN GROUP (ORDER BY n), count(DISTINCT user_id)
		FROM (SELECT r.category_id, `+question.LevelSQL+` AS lvl, r.user_id,
				(ta.answered_at AT TIME ZONE 'UTC')::date AS d, count(*) AS n
			FROM topic_answers ta JOIN topic_rounds r ON r.id = ta.round_id JOIN questions q ON q.id = ta.question_id
			WHERE ta.answered_at > $1::timestamptz - make_interval(days => $2) AND ta.mark <> 'skipped'
			GROUP BY 1, 2, 3, 4) t GROUP BY 1, 2`, now, HealthWindowDays)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var k key
		var p90 float64
		var users int
		if err := rows.Scan(&k.cat, &k.level, &p90, &users); err != nil {
			rows.Close()
			return nil, err
		}
		perDay[k], active[k] = p90, users
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	unseen := map[key]float64{}
	rows, err = s.pool.Query(ctx, `WITH active AS (
			SELECT DISTINCT r.user_id, r.category_id FROM topic_answers ta JOIN topic_rounds r ON r.id = ta.round_id
			WHERE ta.answered_at > $1::timestamptz - make_interval(days => $4)),
		pool AS (SELECT coalesce(q.group_id, q.id) AS k, q.category_id, `+question.LevelSQL+` AS lvl
			FROM questions q WHERE `+servableHealth+`)
		SELECT category_id, lvl, percentile_cont(0.1) WITHIN GROUP (ORDER BY unseen) FROM (
			SELECT a.user_id, a.category_id, p.lvl,
				count(DISTINCT p.k) FILTER (WHERE ps.user_id IS NULL) AS unseen
			FROM active a JOIN pool p ON p.category_id = a.category_id
			LEFT JOIN player_seen ps ON ps.user_id = a.user_id AND ps.seen_key = p.k
			GROUP BY 1, 2, 3) u GROUP BY 1, 2`, now, today, ReleaseDays, HealthWindowDays)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var k key
		var v float64
		if err := rows.Scan(&k.cat, &k.level, &v); err != nil {
			rows.Close()
			return nil, err
		}
		unseen[k] = v
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	cats, err := s.topicStats(ctx, s.pool, 0, today, now)
	if err != nil {
		return nil, err
	}
	h := &Health{RunwayTargetDays: RunwayTargetDays, ReuseTargetDays: ReuseTargetDays, WindowDays: HealthWindowDays,
		Categories: []CategoryHealth{}, Daily: []DailyHealth{}}
	for _, c := range cats {
		ch := CategoryHealth{ID: c.ID, Name: c.Name, Playable: c.Playable, Hidden: c.Hidden, Levels: []HealthCell{}}
		for _, lvl := range levels {
			k := key{c.ID, lvl}
			cell := HealthCell{Level: lvl, Servable: servable[k], ActivePlayers: active[k], AnswersPerDayP90: perDay[k]}
			ch.Servable += cell.Servable
			if u, ok := unseen[k]; ok {
				cell.UnseenP10 = &u
				if perDay[k] > 0 {
					r := u / perDay[k]
					cell.RunwayDays = &r
				}
			}
			switch {
			case cell.Servable == 0:
				cell.Status = "empty"
			case cell.RunwayDays == nil:
				cell.Status = "nodata"
			case *cell.RunwayDays < RunwayTargetDays:
				cell.Status = "low"
			default:
				cell.Status = "ok"
			}
			ch.Levels = append(ch.Levels, cell)
		}
		h.Categories = append(h.Categories, ch)
	}

	reserve := map[string]int{}
	rows, err = s.pool.Query(ctx, `SELECT `+question.LevelSQL+`, count(*) FROM questions q
		WHERE q.status = 'published' AND q.daily_eligible AND (q.expires_at IS NULL OR q.expires_at > $1) AND `+question.NotHidden+` GROUP BY 1`, now)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var lvl string
		var n int
		if err := rows.Scan(&lvl, &n); err != nil {
			rows.Close()
			return nil, err
		}
		reserve[lvl] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	target, err := question.DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	per := question.DailyPerLevel(target)
	for _, lvl := range levels {
		d := DailyHealth{Level: lvl, Reserve: reserve[lvl], PerDay: per[lvl]}
		d.Days = float64(d.Reserve) / float64(max(d.PerDay, 1))
		switch {
		case d.Days < question.ScheduleDays:
			d.Status = "low" // can't even fill the 14-day schedule without repeating
		case d.Days < ReuseTargetDays:
			d.Status = "short" // questions will come round again sooner than the wanted gap
		default:
			d.Status = "ok"
		}
		h.Daily = append(h.Daily, d)
	}
	return h, nil
}
