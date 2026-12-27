package prize

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
)

// maxSkipped caps the skipped list kept on a week. When fewer than three players are eligible it would
// otherwise name every player in the week; the cap keeps the page readable.
const maxSkipped = 100

type Service struct {
	pool      *pgxpool.Pool
	questions *question.Service
	tz        *time.Location
	now       func() time.Time
}

func NewService(pool *pgxpool.Pool, questions *question.Service, tz *time.Location) *Service {
	return &Service{pool: pool, questions: questions, tz: tz, now: time.Now}
}

func (s *Service) SetClock(now func() time.Time) { s.now = now }

func (s *Service) today() string { return s.now().In(s.tz).Format(time.DateOnly) }

// firstWeek is the Monday of the week the Daily Challenge launched in: nothing earlier can have winners.
func firstWeek() string { return question.MondayOf(question.LaunchDay) }

// weekBounds checks week (any day of the wanted week) and returns its Monday and Sunday. Future weeks
// are fine, so a sponsor can be lined up ahead, but not absurdly far ahead.
func (s *Service) weekBounds(week string) (start, end string, err error) {
	if _, perr := time.Parse(time.DateOnly, week); perr != nil {
		return "", "", httpx.BadRequest("week_invalid", "week must be a date, YYYY-MM-DD")
	}
	start = question.MondayOf(week)
	switch {
	case start < firstWeek():
		return "", "", httpx.BadRequest("week_invalid", "that week is before the first Daily Challenge")
	case start > question.AddDays(s.today(), 366):
		return "", "", httpx.BadRequest("week_invalid", "that week is too far ahead")
	}
	return start, question.AddDays(start, 6), nil
}

// lastFinishedWeek is the Monday of the most recent week that is over.
func (s *Service) lastFinishedWeek() string {
	return question.AddDays(question.MondayOf(s.today()), -7)
}

// --- Choosing winners ------------------------------------------------------------------------

// choose walks a week's standings, best first, and takes the first Places eligible players. Anyone
// ineligible who ranked above the last winner is returned with the reasons, so staff can see why they
// didn't win. Standings with the same rank are already in account order, so a dead heat for the last
// prize goes to the earlier account.
func choose(standings []question.Standing) (winners []question.Standing, skipped []Skipped, skippedTotal int) {
	for _, x := range standings {
		if len(winners) == Places {
			break
		}
		reasons := question.PrizeReasons(x.Name, x.Adult, x.DaysPlayed)
		if reasons == nil {
			winners = append(winners, x)
			continue
		}
		skippedTotal++
		if len(skipped) < maxSkipped {
			skipped = append(skipped, Skipped{UserID: x.UserID, Name: x.Name, Rank: x.Rank, Score: x.Score,
				DaysPlayed: x.DaysPlayed, Reasons: reasons})
		}
	}
	if skipped == nil {
		skipped = []Skipped{}
	}
	return winners, skipped, skippedTotal
}

func amountsOrDefault(a []int) []int {
	if len(a) == Places {
		return a
	}
	return append([]int(nil), DefaultAmounts[:]...)
}

// Settle locks in a finished week's winners. It is safe to call again and again: a settled week is
// left alone and false is returned. actor is nil when the system settles on its own.
func (s *Service) Settle(ctx context.Context, week string, actor *int64) (bool, error) {
	start, end, err := s.weekBounds(week)
	if err != nil {
		return false, err
	}
	if end >= s.today() {
		return false, httpx.Conflict("week_not_final", "that week isn't over yet")
	}
	fresh := false
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		row, err := getWeek(ctx, tx, start)
		if err != nil {
			return err
		}
		if row != nil && row.SettledAt != nil {
			return nil // already settled
		}
		standings, _, _, _, err := s.questions.WeekStandings(ctx, start)
		if err != nil {
			return err
		}
		winners, skipped, skippedTotal := choose(standings)

		amounts, sponsorID := amountsOrDefault(nil), (*int64)(nil)
		if row != nil {
			amounts, sponsorID = row.Amounts, row.SponsorID
		}
		if sponsorID == nil {
			active, err := listSponsors(ctx, tx, true)
			if err != nil {
				return err
			}
			if sp := pickRotation(active, start); sp != nil {
				sponsorID = &sp.ID
			}
		}
		at := s.now()
		am, _ := json.Marshal(amounts)
		sk, _ := json.Marshal(skipped)
		if _, err := tx.Exec(ctx, `INSERT INTO prize_weeks (week_start, sponsor_id, amounts, settled_at, settled_by, skipped)
			VALUES ($1::text::date, $2, $3, $4, $5, $6)
			ON CONFLICT (week_start) DO UPDATE SET sponsor_id = $2, amounts = $3, settled_at = $4, settled_by = $5, skipped = $6`,
			start, sponsorID, am, at, actor, sk); err != nil {
			return err
		}
		for i, w := range winners {
			if err := insertPrize(ctx, tx, start, i+1, w, amounts[i], sponsorID, nil); err != nil {
				return err
			}
		}
		fresh = true
		return record(ctx, tx, start, nil, ActSettled, actor, "", map[string]any{
			"winners": len(winners), "skipped": skippedTotal, "sponsorId": sponsorID,
		}, at)
	})
	return fresh, err
}

// carried is the claim a winner already made, kept when a re-settle moves or keeps them in the top three.
type carried struct {
	phone     string
	claimedAt *time.Time
}

func insertPrize(ctx context.Context, q db.Querier, week string, place int, w question.Standing, amount int, sponsorID *int64, c *carried) error {
	status, phone, claimedAt := StatusAwarded, (*string)(nil), (*time.Time)(nil)
	if c != nil {
		status, phone, claimedAt = StatusClaimed, &c.phone, c.claimedAt
	}
	_, err := q.Exec(ctx, `INSERT INTO weekly_prizes (week_start, place, user_id, name_snapshot, amount, sponsor_id, rank,
			score, correct, total_ms, days_played, status, claim_phone, claimed_at)
		VALUES ($1::text::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		week, place, w.UserID, w.Name, amount, sponsorID, w.Rank, w.Score, w.Correct, w.TotalMs, w.DaysPlayed,
		status, phone, claimedAt)
	return err
}

// Resettle works the winners out again. It exists for the cases where the standings changed after the
// week settled (an account was banned, a player declared they're an adult) and is refused once any prize
// in the week has been paid. A winner who is still in the top three keeps their claim.
func (s *Service) Resettle(ctx context.Context, week string, actor int64) error {
	start, _, err := s.weekBounds(week)
	if err != nil {
		return err
	}
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		row, err := getWeek(ctx, tx, start)
		if err != nil {
			return err
		}
		if row == nil || row.SettledAt == nil {
			return httpx.Conflict("week_not_settled", "that week hasn't been settled yet")
		}
		old, err := listPrizes(ctx, tx, start)
		if err != nil {
			return err
		}
		before := make([]int64, 0, len(old))
		claims := map[int64]carried{}
		for _, p := range old {
			if p.Status == StatusPaid {
				return httpx.Conflict("already_paid", "a prize in that week has been paid, so it can't be settled again")
			}
			before = append(before, p.UserID)
			if p.Claimed && p.ClaimPhone != nil {
				claims[p.UserID] = carried{phone: *p.ClaimPhone, claimedAt: p.ClaimedAt}
			}
		}
		standings, _, _, _, err := s.questions.WeekStandings(ctx, start)
		if err != nil {
			return err
		}
		winners, skipped, skippedTotal := choose(standings)

		// Keep a row only when the same player holds the same place; rebuild the rest.
		keep := map[int]bool{}
		oldAt := map[int]Prize{}
		for _, p := range old {
			oldAt[p.Place] = p
		}
		for i, w := range winners {
			if p, ok := oldAt[i+1]; ok && p.UserID == w.UserID {
				keep[i+1] = true
			}
		}
		for _, p := range old {
			if !keep[p.Place] {
				if _, err := tx.Exec(ctx, `DELETE FROM weekly_prizes WHERE id = $1`, p.ID); err != nil {
					return err
				}
			}
		}
		after := make([]int64, 0, len(winners))
		for i, w := range winners {
			after = append(after, w.UserID)
			if keep[i+1] {
				if _, err := tx.Exec(ctx, `UPDATE weekly_prizes SET name_snapshot = $2, rank = $3, score = $4, correct = $5,
					total_ms = $6, days_played = $7 WHERE id = $1`, oldAt[i+1].ID, w.Name, w.Rank, w.Score, w.Correct,
					w.TotalMs, w.DaysPlayed); err != nil {
					return err
				}
				continue
			}
			var c *carried
			if cc, ok := claims[w.UserID]; ok {
				c = &cc
			}
			if err := insertPrize(ctx, tx, start, i+1, w, row.Amounts[i], row.SponsorID, c); err != nil {
				return err
			}
		}
		sk, _ := json.Marshal(skipped)
		if _, err := tx.Exec(ctx, `UPDATE prize_weeks SET skipped = $2 WHERE week_start = $1::text::date`, start, sk); err != nil {
			return err
		}
		return record(ctx, tx, start, nil, ActResettled, &actor, "", map[string]any{
			"before": before, "after": after, "skipped": skippedTotal,
		}, s.now())
	})
}

// SettleDue settles the most recent finished week if nobody has yet. Reading prizes and the daily job
// both call it, so the winners appear without anyone pressing a button.
func (s *Service) SettleDue(ctx context.Context) (bool, error) {
	last := s.lastFinishedWeek()
	if last < firstWeek() {
		return false, nil
	}
	var settled bool
	err := s.pool.QueryRow(ctx, `SELECT coalesce((SELECT settled_at IS NOT NULL FROM prize_weeks WHERE week_start = $1::text::date), false)`, last).Scan(&settled)
	if err != nil || settled {
		return false, err
	}
	return s.Settle(ctx, last, nil)
}

// settleQuietly is SettleDue for reads: a failure is logged but doesn't stop the player seeing the page.
func (s *Service) settleQuietly(ctx context.Context) {
	if _, err := s.SettleDue(ctx); err != nil {
		slog.Error("settling last week's prizes", "err", err)
	}
}

// --- Claiming and paying ---------------------------------------------------------------------

// Claim records the number a winner wants to be paid on. It can be changed until the prize is paid.
func (s *Service) Claim(ctx context.Context, userID, prizeID int64, rawPhone string) (*MyPrize, error) {
	phone, ok := auth.NormalizePhone(rawPhone)
	if !ok {
		return nil, httpx.BadRequest("phone_invalid", "enter an Ethiopian mobile number, like 0911 234 567")
	}
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		p, err := getPrize(ctx, tx, prizeID)
		if err != nil {
			return err
		}
		if p == nil || p.UserID != userID {
			return httpx.NotFound("prize not found")
		}
		if p.Status == StatusPaid {
			return httpx.Conflict("already_paid", "that prize has already been paid")
		}
		if p.Status == StatusClaimed && p.ClaimPhone != nil && *p.ClaimPhone == phone {
			return nil // the same number again
		}
		action := ActClaimed
		if p.Status == StatusClaimed {
			action = ActClaimUpdated
		}
		at := s.now()
		if _, err := tx.Exec(ctx, `UPDATE weekly_prizes SET status = 'claimed', claim_phone = $2, claimed_at = $3 WHERE id = $1`,
			prizeID, phone, at); err != nil {
			return err
		}
		// The audit trail is visible to editors, so it keeps only the end of the number.
		return record(ctx, tx, p.WeekStart, &prizeID, action, &userID, "", map[string]any{"phoneEnding": phone[len(phone)-3:]}, at)
	})
	if err != nil {
		return nil, err
	}
	mine, err := s.myPrizes(ctx, userID, prizeID)
	if err != nil || len(mine) == 0 {
		return nil, err
	}
	return &mine[0], nil
}

// MarkPaid records that staff have sent a prize. It is exactly-once: the state check, under the prize
// lock, means a second call gets already_paid instead of paying twice. The prize needs a number first.
func (s *Service) MarkPaid(ctx context.Context, prizeID, adminID int64, note string) (*Prize, error) {
	note = strings.TrimSpace(note)
	if utf8.RuneCountInString(note) > maxNote {
		return nil, httpx.BadRequest("note_invalid", "the note is too long")
	}
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		p, err := getPrize(ctx, tx, prizeID)
		if err != nil {
			return err
		}
		if p == nil {
			return httpx.NotFound("prize not found")
		}
		if p.Status == StatusPaid {
			return httpx.Conflict("already_paid", "that prize has already been paid")
		}
		if p.Status != StatusClaimed {
			return httpx.Conflict("not_claimed", "the winner hasn't given a number to be paid on yet")
		}
		at := s.now()
		if _, err := tx.Exec(ctx, `UPDATE weekly_prizes SET status = 'paid', paid_by = $2, paid_at = $3, paid_note = $4 WHERE id = $1`,
			prizeID, adminID, at, note); err != nil {
			return err
		}
		return record(ctx, tx, p.WeekStart, &prizeID, ActPaid, &adminID, note, map[string]any{
			"userId": p.UserID, "amount": p.Amount, "place": p.Place,
		}, at)
	})
	if err != nil {
		return nil, err
	}
	return getPrize(ctx, s.pool, prizeID)
}

// --- Weeks and sponsors, for staff -----------------------------------------------------------

// AssignWeek sets by hand a coming (or unsettled) week's sponsor and prize amounts. It replaces the
// earlier assignment: a nil sponsor means "let rotation pick", no amounts means the defaults.
func (s *Service) AssignWeek(ctx context.Context, week string, sponsorID *int64, amounts []int, actor int64) error {
	start, _, err := s.weekBounds(week)
	if err != nil {
		return err
	}
	if len(amounts) != 0 {
		if len(amounts) != Places {
			return httpx.BadRequest("amounts_invalid", "give the prize for each of the three places")
		}
		for _, a := range amounts {
			if a < 1 || a > 1_000_000 {
				return httpx.BadRequest("amounts_invalid", "each prize must be between 1 and 1,000,000 Birr")
			}
		}
	}
	amounts = amountsOrDefault(amounts)
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		if sponsorID != nil {
			sp, err := getSponsor(ctx, tx, *sponsorID)
			if err != nil {
				return err
			}
			if sp == nil || !sp.Active {
				return httpx.BadRequest("sponsor_invalid", "pick an active sponsor")
			}
		}
		row, err := getWeek(ctx, tx, start)
		if err != nil {
			return err
		}
		if row != nil && row.SettledAt != nil {
			return httpx.Conflict("week_settled", "that week has settled, so its sponsor and prizes are fixed")
		}
		at := s.now()
		am, _ := json.Marshal(amounts)
		if _, err := tx.Exec(ctx, `INSERT INTO prize_weeks (week_start, sponsor_id, amounts, assigned_by, assigned_at)
			VALUES ($1::text::date, $2, $3, $4, $5)
			ON CONFLICT (week_start) DO UPDATE SET sponsor_id = $2, amounts = $3, assigned_by = $4, assigned_at = $5`,
			start, sponsorID, am, actor, at); err != nil {
			return err
		}
		return record(ctx, tx, start, nil, ActAssigned, &actor, "", map[string]any{"sponsorId": sponsorID, "amounts": amounts}, at)
	})
}

// Week is one week in full. Payout numbers are only included when withPhones is set (admins).
func (s *Service) Week(ctx context.Context, week string, withPhones bool) (*WeekView, error) {
	start, end, err := s.weekBounds(week)
	if err != nil {
		return nil, err
	}
	row, err := getWeek(ctx, s.pool, start)
	if err != nil {
		return nil, err
	}
	v := &WeekView{WeekStart: start, WeekEnd: end, Final: end < s.today(), Amounts: amountsOrDefault(nil),
		Winners: []Prize{}, Skipped: []Skipped{}}
	if row != nil {
		v.Amounts, v.Skipped = row.Amounts, row.Skipped
		v.SettledAt, v.SettledBy = row.SettledAt, row.SettledBy
		v.Settled = row.SettledAt != nil
		v.Assigned = row.AssignedBy != nil
	}
	switch {
	case row != nil && row.SponsorID != nil:
		v.Sponsor, err = getSponsor(ctx, s.pool, *row.SponsorID)
	case !v.Settled:
		var active []Sponsor
		if active, err = listSponsors(ctx, s.pool, true); err == nil {
			v.Sponsor = pickRotation(active, start)
		}
	}
	if err != nil {
		return nil, err
	}
	if v.Winners, err = listPrizes(ctx, s.pool, start); err != nil {
		return nil, err
	}
	if !withPhones {
		for i := range v.Winners {
			v.Winners[i].ClaimPhone = nil
		}
	}
	if v.Events, err = listEvents(ctx, s.pool, start); err != nil {
		return nil, err
	}
	return v, nil
}

// Weeks lists every week with winners or a hand-set sponsor, plus each finished week nobody has settled
// yet, newest first.
func (s *Service) Weeks(ctx context.Context) ([]WeekSummary, error) {
	rows, err := s.pool.Query(ctx, `SELECT w.week_start::text, w.settled_at, sp.name, count(p.id),
			count(p.id) FILTER (WHERE p.status <> 'awarded'), count(p.id) FILTER (WHERE p.status = 'paid'),
			coalesce(sum(p.amount), 0)
		FROM prize_weeks w LEFT JOIN sponsors sp ON sp.id = w.sponsor_id
			LEFT JOIN weekly_prizes p ON p.week_start = w.week_start
		GROUP BY w.week_start, w.settled_at, sp.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	today := s.today()
	have := map[string]bool{}
	out := []WeekSummary{}
	for rows.Next() {
		var w WeekSummary
		if err := rows.Scan(&w.WeekStart, &w.SettledAt, &w.SponsorName, &w.Winners, &w.Claimed, &w.Paid, &w.TotalAmount); err != nil {
			return nil, err
		}
		w.WeekEnd = question.AddDays(w.WeekStart, 6)
		w.Final = w.WeekEnd < today
		w.Settled = w.SettledAt != nil
		have[w.WeekStart] = true
		out = append(out, w)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for wk := s.lastFinishedWeek(); wk >= firstWeek(); wk = question.AddDays(wk, -7) {
		if !have[wk] {
			out = append(out, WeekSummary{WeekStart: wk, WeekEnd: question.AddDays(wk, 6), Final: true})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].WeekStart > out[j].WeekStart })
	return out, nil
}

var colorRE = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

func cleanName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if n := utf8.RuneCountInString(name); n < 1 || n > 80 {
		return "", httpx.BadRequest("sponsor_invalid", "the sponsor's name must be 1 to 80 characters")
	}
	return name, nil
}

func cleanTagline(t Localized) (Localized, error) {
	t.En, t.Am = strings.TrimSpace(t.En), strings.TrimSpace(t.Am)
	if utf8.RuneCountInString(t.En) > 160 || utf8.RuneCountInString(t.Am) > 160 {
		return t, httpx.BadRequest("sponsor_invalid", "a tagline can be at most 160 characters")
	}
	return t, nil
}

func cleanColor(c string) (string, error) {
	c = strings.TrimSpace(c)
	if !colorRE.MatchString(c) {
		return "", httpx.BadRequest("sponsor_invalid", "the colour must look like #B5386A")
	}
	return strings.ToUpper(c), nil
}

func cleanURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || len(raw) > 500 {
		return "", httpx.BadRequest("sponsor_invalid", "links must be http(s) addresses")
	}
	return raw, nil
}

func cleanPhones(in []string) ([]string, error) {
	if len(in) > 5 {
		return nil, httpx.BadRequest("sponsor_invalid", "a sponsor can list at most 5 phone numbers")
	}
	out := []string{}
	seen := map[string]bool{}
	for _, raw := range in {
		p, ok := auth.NormalizePhone(raw)
		if !ok {
			return nil, httpx.BadRequest("sponsor_invalid", "\""+raw+"\" isn't an Ethiopian mobile number")
		}
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out, nil
}

func (s *Service) Sponsors(ctx context.Context) ([]Sponsor, error) {
	return listSponsors(ctx, s.pool, false)
}

func (s *Service) CreateSponsor(ctx context.Context, in SponsorInput, actor int64) (*Sponsor, error) {
	name, err := cleanName(in.Name)
	if err != nil {
		return nil, err
	}
	sp := Sponsor{Name: name, Color: "#4F46E5", Phones: []string{}, Active: true}
	if in.Tagline != nil {
		if sp.Tagline, err = cleanTagline(*in.Tagline); err != nil {
			return nil, err
		}
	}
	if in.Color != nil {
		if sp.Color, err = cleanColor(*in.Color); err != nil {
			return nil, err
		}
	}
	if in.LogoURL != nil {
		if sp.LogoURL, err = cleanURL(*in.LogoURL); err != nil {
			return nil, err
		}
	}
	if in.LinkURL != nil {
		if sp.LinkURL, err = cleanURL(*in.LinkURL); err != nil {
			return nil, err
		}
	}
	if in.Phones != nil {
		if sp.Phones, err = cleanPhones(in.Phones); err != nil {
			return nil, err
		}
	}
	if in.Active != nil {
		sp.Active = *in.Active
	}
	tag, _ := json.Marshal(sp.Tagline)
	ph, _ := json.Marshal(sp.Phones)
	at := s.now()
	created, err := scanSponsor(s.pool.QueryRow(ctx, `INSERT INTO sponsors (name, tagline, color, logo_url, link_url, phones, active,
			updated_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING `+sponsorCols,
		sp.Name, tag, sp.Color, sp.LogoURL, sp.LinkURL, ph, sp.Active, actor, at))
	return created, err
}

func (s *Service) PatchSponsor(ctx context.Context, id int64, p SponsorPatch, actor int64) (*Sponsor, error) {
	var out *Sponsor
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		cur, err := scanSponsor(tx.QueryRow(ctx, `SELECT `+sponsorCols+` FROM sponsors WHERE id = $1 FOR UPDATE`, id))
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.NotFound("sponsor not found")
		}
		if err != nil {
			return err
		}
		if p.Name != nil {
			if cur.Name, err = cleanName(*p.Name); err != nil {
				return err
			}
		}
		if p.Tagline != nil {
			if cur.Tagline, err = cleanTagline(*p.Tagline); err != nil {
				return err
			}
		}
		if p.Color != nil {
			if cur.Color, err = cleanColor(*p.Color); err != nil {
				return err
			}
		}
		if p.LogoURL != nil {
			if cur.LogoURL, err = cleanURL(*p.LogoURL); err != nil {
				return err
			}
		}
		if p.LinkURL != nil {
			if cur.LinkURL, err = cleanURL(*p.LinkURL); err != nil {
				return err
			}
		}
		if p.Phones != nil {
			if cur.Phones, err = cleanPhones(*p.Phones); err != nil {
				return err
			}
		}
		if p.Active != nil {
			cur.Active = *p.Active
		}
		tag, _ := json.Marshal(cur.Tagline)
		ph, _ := json.Marshal(cur.Phones)
		out, err = scanSponsor(tx.QueryRow(ctx, `UPDATE sponsors SET name = $2, tagline = $3, color = $4, logo_url = $5, link_url = $6,
				phones = $7, active = $8, updated_by = $9, updated_at = $10 WHERE id = $1 RETURNING `+sponsorCols,
			id, cur.Name, tag, cur.Color, cur.LogoURL, cur.LinkURL, ph, cur.Active, actor, s.now()))
		return err
	})
	return out, err
}

// --- Players ---------------------------------------------------------------------------------

func toMine(p Prize, sponsors map[int64]*Sponsor) MyPrize {
	m := MyPrize{ID: p.ID, WeekStart: p.WeekStart, Place: p.Place, Amount: p.Amount, Status: p.Status,
		ClaimPhone: p.ClaimPhone, ClaimedAt: p.ClaimedAt, PaidAt: p.PaidAt}
	if p.SponsorID != nil {
		m.Sponsor = sponsors[*p.SponsorID]
	}
	return m
}

func (s *Service) sponsorMap(ctx context.Context) (map[int64]*Sponsor, error) {
	all, err := listSponsors(ctx, s.pool, false)
	if err != nil {
		return nil, err
	}
	m := make(map[int64]*Sponsor, len(all))
	for i := range all {
		m[all[i].ID] = &all[i]
	}
	return m, nil
}

// myPrizes returns the caller's prizes, newest week first. A non-zero only restricts it to one prize.
func (s *Service) myPrizes(ctx context.Context, userID, only int64) ([]MyPrize, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+prizeCols+prizeFrom+` WHERE p.user_id = $1 AND ($2 = 0 OR p.id = $2)
		ORDER BY p.week_start DESC`, userID, only)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ps []Prize
	for rows.Next() {
		p, err := scanPrize(rows)
		if err != nil {
			return nil, err
		}
		ps = append(ps, *p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sponsors, err := s.sponsorMap(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]MyPrize, 0, len(ps))
	for _, p := range ps {
		out = append(out, toMine(p, sponsors))
	}
	return out, nil
}

// Mine lists every prize the caller has won.
func (s *Service) Mine(ctx context.Context, userID int64) ([]MyPrize, error) {
	s.settleQuietly(ctx)
	return s.myPrizes(ctx, userID, 0)
}

// Current is what this week's prize is, and where the caller stands for it.
func (s *Service) Current(ctx context.Context, userID int64) (*Current, error) {
	s.settleQuietly(ctx)
	start := question.MondayOf(s.today())
	c := &Current{WeekStart: start, WeekEnd: question.AddDays(start, 6), Amounts: amountsOrDefault(nil),
		MinDays: question.MinDaysForPrize, Claimable: []MyPrize{}}
	row, err := getWeek(ctx, s.pool, start)
	if err != nil {
		return nil, err
	}
	if row != nil {
		c.Amounts = row.Amounts
	}
	if row != nil && row.SponsorID != nil {
		c.Sponsor, err = getSponsor(ctx, s.pool, *row.SponsorID)
	} else {
		var active []Sponsor
		if active, err = listSponsors(ctx, s.pool, true); err == nil {
			c.Sponsor = pickRotation(active, start)
		}
	}
	if err != nil {
		return nil, err
	}

	var name string
	var adult bool
	var days int
	if err := s.pool.QueryRow(ctx, `SELECT u.display_name, u.adult,
			(SELECT count(*) FROM daily_attempts a WHERE a.user_id = u.id AND a.finished_at IS NOT NULL
				AND a.day BETWEEN $2::text::date AND $2::text::date + 6)
		FROM users u WHERE u.id = $1`, userID, start).Scan(&name, &adult, &days); err != nil {
		return nil, err
	}
	c.Eligibility = Eligibility{SignedUp: strings.TrimSpace(name) != "", Adult: adult, EnoughDays: days >= question.MinDaysForPrize,
		DaysPlayed: days}
	c.Eligibility.Eligible = c.Eligibility.SignedUp && c.Eligibility.Adult && c.Eligibility.EnoughDays

	mine, err := s.myPrizes(ctx, userID, 0)
	if err != nil {
		return nil, err
	}
	for _, m := range mine {
		if m.Status == StatusAwarded {
			c.Claimable = append(c.Claimable, m)
		}
	}
	return c, nil
}

// LastWeek is last week's result: the winners, and the caller's own prize if they won one.
func (s *Service) LastWeek(ctx context.Context, userID int64) (*LastWeek, error) {
	s.settleQuietly(ctx)
	start := s.lastFinishedWeek()
	l := &LastWeek{WeekStart: start, WeekEnd: question.AddDays(start, 6), Amounts: amountsOrDefault(nil), Winners: []Winner{}}
	if start < firstWeek() {
		return l, nil // the game hadn't launched
	}
	row, err := getWeek(ctx, s.pool, start)
	if err != nil {
		return nil, err
	}
	if row == nil || row.SettledAt == nil {
		return l, nil
	}
	l.Settled, l.Amounts = true, row.Amounts
	if row.SponsorID != nil {
		if l.Sponsor, err = getSponsor(ctx, s.pool, *row.SponsorID); err != nil {
			return nil, err
		}
	}
	prizes, err := listPrizes(ctx, s.pool, start)
	if err != nil {
		return nil, err
	}
	var mineID int64
	for _, p := range prizes {
		l.Winners = append(l.Winners, Winner{Place: p.Place, Name: p.Name, Score: p.Score, Amount: p.Amount,
			Status: p.Status, Me: p.UserID == userID})
		if p.UserID == userID {
			mineID = p.ID
		}
	}
	if mineID != 0 {
		mine, err := s.myPrizes(ctx, userID, mineID)
		if err != nil {
			return nil, err
		}
		if len(mine) > 0 {
			l.Me = &mine[0]
		}
	}
	return l, nil
}
