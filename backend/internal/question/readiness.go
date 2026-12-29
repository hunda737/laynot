package question

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// ReserveDays is how many more days of sets one level's fresh questions can fill.
type ReserveDays struct {
	Level  string
	Fresh  int
	PerDay int
	Days   float64
}

// Readiness is how prepared the Daily Challenge is: the coming week, and what is left to fill later days.
type Readiness struct {
	Days    []ScheduleRow // today first, ScheduleDays long
	Reserve []ReserveDays // only the levels a day uses
}

// Approved is how many of the coming days players will be able to play.
func (r *Readiness) Approved() (n int) {
	for _, d := range r.Days {
		if d.Playable {
			n++
		}
	}
	return n
}

// ReserveLeft is the level that runs out first. ok is false when a day needs no questions at all.
func (r *Readiness) ReserveLeft() (least ReserveDays, ok bool) {
	for _, l := range r.Reserve {
		if !ok || l.Days < least.Days {
			least, ok = l, true
		}
	}
	return least, ok
}

// Readiness only reads: picking and approving days is always an editor's job. A question is fresh when it
// is published, reserved for daily, in no set from today on, and not used in the last DailyReuseDays.
// Pool health counts the whole reserve instead, used or not.
func (s *Service) Readiness(ctx context.Context) (*Readiness, error) {
	days, err := s.Schedule(ctx, "", "")
	if err != nil {
		return nil, err
	}
	target, err := DailyTarget(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `SELECT `+levelExpr+`, count(DISTINCT coalesce(q.group_id, q.id)) FROM questions q
		WHERE q.status = 'published' AND q.daily_eligible AND (q.expires_at IS NULL OR q.expires_at > $1) AND `+NotHidden+`
			AND (q.last_daily_day IS NULL OR q.last_daily_day <= $2::text::date - $3::int)
			AND NOT EXISTS (SELECT 1 FROM daily_sets d WHERE d.day >= $2::text::date
				AND d.items @> jsonb_build_array(jsonb_build_object('questionId', q.id)))
		GROUP BY 1`, s.now(), s.Today(), DailyReuseDays)
	if err != nil {
		return nil, err
	}
	fresh := map[string]int{}
	var level string
	var n int
	if _, err := pgx.ForEachRow(rows, []any{&level, &n}, func() error { fresh[level] = n; return nil }); err != nil {
		return nil, err
	}
	r := &Readiness{Days: days}
	for _, m := range DailyMixFor(target) {
		if m.Count > 0 {
			r.Reserve = append(r.Reserve, ReserveDays{m.Level, fresh[m.Level], m.Count, float64(fresh[m.Level]) / float64(m.Count)})
		}
	}
	return r, nil
}
