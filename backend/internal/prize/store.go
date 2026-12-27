package prize

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/db"
)

// --- Sponsors --------------------------------------------------------------------------------

const sponsorCols = `id, name, tagline, color, logo_url, link_url, phones, active, created_at, updated_at`

func scanSponsor(row pgx.Row) (*Sponsor, error) {
	var s Sponsor
	var tagline, phones []byte
	if err := row.Scan(&s.ID, &s.Name, &tagline, &s.Color, &s.LogoURL, &s.LinkURL, &phones, &s.Active, &s.CreatedAt, &s.UpdatedAt); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(tagline, &s.Tagline); err != nil {
		return nil, err
	}
	s.Phones = []string{}
	if err := json.Unmarshal(phones, &s.Phones); err != nil {
		return nil, err
	}
	return &s, nil
}

// getSponsor returns nil when there is no such sponsor.
func getSponsor(ctx context.Context, q db.Querier, id int64) (*Sponsor, error) {
	s, err := scanSponsor(q.QueryRow(ctx, `SELECT `+sponsorCols+` FROM sponsors WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return s, err
}

func listSponsors(ctx context.Context, q db.Querier, activeOnly bool) ([]Sponsor, error) {
	rows, err := q.Query(ctx, `SELECT `+sponsorCols+` FROM sponsors WHERE active OR NOT $1 ORDER BY id`, activeOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Sponsor{}
	for rows.Next() {
		s, err := scanSponsor(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *s)
	}
	return out, rows.Err()
}

// rotationIndex numbers the Monday-start weeks from RotationAnchor, never negative.
func rotationIndex(weekStart string) int {
	a, _ := time.Parse(time.DateOnly, RotationAnchor)
	w, _ := time.Parse(time.DateOnly, weekStart)
	days := int(w.Sub(a).Hours() / 24)
	weeks := days / 7
	if days%7 != 0 && days < 0 {
		weeks-- // floor, like Math.floor in the app
	}
	return weeks
}

// pickRotation chooses a week's sponsor round-robin from the sponsors given (in id order), or nil if none.
func pickRotation(sponsors []Sponsor, weekStart string) *Sponsor {
	n := len(sponsors)
	if n == 0 {
		return nil
	}
	i := ((rotationIndex(weekStart) % n) + n) % n
	s := sponsors[i]
	return &s
}

// --- Weeks -----------------------------------------------------------------------------------

type weekRow struct {
	SponsorID  *int64
	Amounts    []int
	AssignedBy *int64
	SettledAt  *time.Time
	SettledBy  *int64
	Skipped    []Skipped
}

// getWeek returns nil when the week has no row yet.
func getWeek(ctx context.Context, q db.Querier, week string) (*weekRow, error) {
	var w weekRow
	var amounts, skipped []byte
	err := q.QueryRow(ctx, `SELECT sponsor_id, amounts, assigned_by, settled_at, settled_by, skipped
		FROM prize_weeks WHERE week_start = $1::text::date`, week).
		Scan(&w.SponsorID, &amounts, &w.AssignedBy, &w.SettledAt, &w.SettledBy, &skipped)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(amounts, &w.Amounts); err != nil {
		return nil, err
	}
	w.Skipped = []Skipped{}
	if err := json.Unmarshal(skipped, &w.Skipped); err != nil {
		return nil, err
	}
	return &w, nil
}

// --- Prizes ----------------------------------------------------------------------------------

const prizeCols = `p.id, p.week_start::text, p.place, p.user_id, p.name_snapshot, p.amount, p.sponsor_id, p.rank,
	p.score, p.correct, p.total_ms, p.days_played, p.status, p.claim_phone, p.claimed_at, p.paid_by,
	pb.display_name, p.paid_at, p.paid_note`

const prizeFrom = ` FROM weekly_prizes p LEFT JOIN users pb ON pb.id = p.paid_by`

func scanPrize(row pgx.Row) (*Prize, error) {
	var p Prize
	if err := row.Scan(&p.ID, &p.WeekStart, &p.Place, &p.UserID, &p.Name, &p.Amount, &p.SponsorID, &p.Rank,
		&p.Score, &p.Correct, &p.TotalMs, &p.DaysPlayed, &p.Status, &p.ClaimPhone, &p.ClaimedAt, &p.PaidBy,
		&p.PaidByName, &p.PaidAt, &p.PaidNote); err != nil {
		return nil, err
	}
	p.Claimed = p.Status != StatusAwarded
	return &p, nil
}

func listPrizes(ctx context.Context, q db.Querier, week string) ([]Prize, error) {
	rows, err := q.Query(ctx, `SELECT `+prizeCols+prizeFrom+` WHERE p.week_start = $1::text::date ORDER BY p.place`, week)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Prize{}
	for rows.Next() {
		p, err := scanPrize(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

// getPrize returns nil when there is no such prize.
func getPrize(ctx context.Context, q db.Querier, id int64) (*Prize, error) {
	p, err := scanPrize(q.QueryRow(ctx, `SELECT `+prizeCols+prizeFrom+` WHERE p.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return p, err
}

// --- Audit -----------------------------------------------------------------------------------

// record writes one audit event. actor is nil when the system did it.
func record(ctx context.Context, q db.Querier, week string, prizeID *int64, action string, actor *int64, note string, data any, at time.Time) error {
	if data == nil {
		data = map[string]any{}
	}
	b, err := json.Marshal(data)
	if err != nil {
		return err
	}
	_, err = q.Exec(ctx, `INSERT INTO prize_events (week_start, prize_id, action, actor_id, note, data, created_at)
		VALUES ($1::text::date, $2, $3, $4, $5, $6, $7)`, week, prizeID, action, actor, note, b, at)
	return err
}

func listEvents(ctx context.Context, q db.Querier, week string) ([]Event, error) {
	rows, err := q.Query(ctx, `SELECT e.id, e.prize_id, e.action, e.actor_id, u.display_name, e.note, e.data, e.created_at
		FROM prize_events e LEFT JOIN users u ON u.id = e.actor_id
		WHERE e.week_start = $1::text::date ORDER BY e.id`, week)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var e Event
		var data []byte
		if err := rows.Scan(&e.ID, &e.PrizeID, &e.Action, &e.ActorID, &e.ActorName, &e.Note, &data, &e.CreatedAt); err != nil {
			return nil, err
		}
		e.Data = json.RawMessage(data)
		out = append(out, e)
	}
	return out, rows.Err()
}

func lock(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, lockKey)
	return err
}
