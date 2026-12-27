// Package staffalert reminds editors and admins, through the bot, to approve coming Daily Challenge days
// and to write more questions. It never picks or approves anything itself.
package staffalert

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/question"
)

const (
	MorningHour = 9  // from here: the next MorningDays days
	EveningHour = 18 // from here: only today and tomorrow, which are urgent
	MorningDays = 3
	EveningDays = 2

	ReserveLowDays   = 7 // warn when a level's fresh questions fill fewer days than this
	ReserveEveryDays = 7 // and say so at most this often
)

const (
	kindMorning = "morning"
	kindEvening = "evening"
	kindReserve = "reserve"
)

// Sender delivers one message. It returns auth.ErrChatUnavailable when that person can't be written to.
type Sender interface {
	SendMessage(ctx context.Context, chatID int64, text string) error
}

// LogSender writes messages to the log instead of sending them. For development.
type LogSender struct{}

func (LogSender) SendMessage(ctx context.Context, chatID int64, text string) error {
	slog.InfoContext(ctx, "staff reminder (not sent: STAFF_ALERTS=console)", "telegramId", chatID, "text", text)
	return nil
}

type Service struct {
	pool      *pgxpool.Pool
	questions *question.Service
	send      Sender
	adminIDs  map[int64]bool // ADMIN_TELEGRAM_IDS: told even before their first sign-in
	tz        *time.Location
	now       func() time.Time
}

func NewService(pool *pgxpool.Pool, q *question.Service, send Sender, adminIDs map[int64]bool, tz *time.Location) *Service {
	return &Service{pool: pool, questions: q, send: send, adminIDs: adminIDs, tz: tz, now: time.Now}
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// Run sends whatever is due now. Call it often: each reminder goes out at most once a day. If nobody
// could be reached because of a passing problem, a later call tries again.
func (s *Service) Run(ctx context.Context) error {
	local := s.now().In(s.tz)
	if local.Hour() < MorningHour {
		return nil
	}
	r, err := s.questions.Readiness(ctx)
	if err != nil {
		return err
	}
	kind, days := kindMorning, MorningDays
	if local.Hour() >= EveningHour {
		kind, days = kindEvening, EveningDays
	}
	today := local.Format(time.DateOnly)
	var errs []error
	if text := approvalText(r, days); text != "" {
		errs = append(errs, s.once(ctx, today, kind, 1, text))
	}
	if text := reserveText(r); text != "" {
		errs = append(errs, s.once(ctx, today, kindReserve, ReserveEveryDays, text))
	}
	return errors.Join(errs...)
}

// SendNow sends the current state to all staff whatever the hour, for a hand test or launch day. It
// doesn't count as one of the scheduled reminders. It returns how many people got it.
func (s *Service) SendNow(ctx context.Context) (int, error) {
	r, err := s.questions.Readiness(ctx)
	if err != nil {
		return 0, err
	}
	ids, err := s.recipients(ctx)
	if err != nil {
		return 0, err
	}
	return s.broadcast(ctx, ids, Summary(r))
}

// once claims the reminder before sending, so two servers can't both send it. every is the gap in days.
func (s *Service) once(ctx context.Context, day, kind string, every int, text string) error {
	ids, err := s.recipients(ctx)
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		return errors.New("nobody to remind: no editor or admin has signed in with Telegram, and ADMIN_TELEGRAM_IDS is empty")
	}
	tag, err := s.pool.Exec(ctx, `INSERT INTO staff_alerts (day, kind, sent_at)
		SELECT $1::text::date, $2::text, $4
		WHERE NOT EXISTS (SELECT 1 FROM staff_alerts WHERE kind = $2::text AND day > $1::text::date - $3::int)
		ON CONFLICT DO NOTHING`, day, kind, every, s.now())
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	sent, sendErr := s.broadcast(ctx, ids, text)
	if sent > 0 || sendErr == nil {
		return nil // someone was told, or trying again wouldn't help
	}
	// Give it back even when the server is shutting down, or today's reminder would be lost.
	_, err = s.pool.Exec(context.WithoutCancel(ctx), `DELETE FROM staff_alerts WHERE day = $1::text::date AND kind = $2`, day, kind)
	return errors.Join(sendErr, err)
}

// broadcast returns how many got the message, and an error if any send failed for a reason that may pass.
func (s *Service) broadcast(ctx context.Context, ids []int64, text string) (sent int, err error) {
	for _, id := range ids {
		sendErr := s.send.SendMessage(ctx, id, text)
		if sendErr == nil {
			sent++
			continue
		}
		slog.ErrorContext(ctx, "could not send a staff reminder", "telegramId", id, "err", sendErr)
		if !errors.Is(sendErr, auth.ErrChatUnavailable) {
			err = sendErr
		}
	}
	return sent, err
}

// recipients are active editors and admins with a Telegram account, and the listed admins who have not
// signed in yet. A listed admin whose account is banned or closed gets nothing.
func (s *Service) recipients(ctx context.Context) ([]int64, error) {
	rows, err := s.pool.Query(ctx, `SELECT i.subject, u.status = 'active', u.role IN ($1, $2)
		FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = 'telegram'
			AND (u.role IN ($1, $2) OR i.subject = ANY($3))`, auth.RoleEditor, auth.RoleAdmin, s.listed())
	if err != nil {
		return nil, err
	}
	want := map[int64]bool{}
	for id := range s.adminIDs {
		want[id] = true
	}
	var subject string
	var active, staff bool
	if _, err := pgx.ForEachRow(rows, []any{&subject, &active, &staff}, func() error {
		id, err := strconv.ParseInt(subject, 10, 64)
		if err != nil {
			return nil // not a chat we can write to
		}
		want[id] = active && (staff || s.adminIDs[id])
		return nil
	}); err != nil {
		return nil, err
	}
	var ids []int64
	for id, ok := range want {
		if ok {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids, nil
}

func (s *Service) listed() []string {
	out := []string{}
	for id := range s.adminIDs {
		out = append(out, strconv.FormatInt(id, 10))
	}
	return out
}

// --- Wording ---------------------------------------------------------------------------------

func dayName(i int, day string) string {
	t, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return day
	}
	name := t.Format("Mon 2 Jan")
	switch i {
	case 0:
		return "Today, " + name
	case 1:
		return "Tomorrow, " + name
	}
	return name
}

func dayState(d question.ScheduleRow) string {
	switch d.Status {
	case "approved":
		return "approved"
	case "draft":
		return fmt.Sprintf("draft, %d of %d picked", d.Count, d.Target)
	}
	return "nothing picked"
}

// approvalText lists which of the first n days are not approved, or is "" when all are.
func approvalText(r *question.Readiness, n int) string {
	var b strings.Builder
	for i, d := range r.Days[:min(n, len(r.Days))] {
		if !d.Playable {
			fmt.Fprintf(&b, "\n• %s: %s", dayName(i, d.Day), dayState(d))
		}
	}
	if b.Len() == 0 {
		return ""
	}
	return "Laynot: the Daily Challenge needs approval\n" + b.String() + fmt.Sprintf(
		"\n\nPlayers see “unavailable” on a day nobody approved. Open Daily in the admin portal to pick and approve. "+
			"%d of the next %d days are approved.", r.Approved(), len(r.Days))
}

// reserveText warns when a level is running out of fresh questions, or is "" when none is.
func reserveText(r *question.Readiness) string {
	least, ok := r.ReserveLeft()
	if !ok || least.Days >= ReserveLowDays {
		return ""
	}
	return "Laynot: daily questions are running low\n" + reserveLines(r) +
		"\n\nThese are published daily questions that are not scheduled yet and were not used in the last " +
		strconv.Itoa(question.DailyReuseDays) + " days. After that, days repeat old questions. " +
		"Add questions marked for the Daily Challenge in the admin portal."
}

func reserveLines(r *question.Readiness) string {
	var b strings.Builder
	for _, l := range r.Reserve {
		fmt.Fprintf(&b, "\n• %s: %d left, enough for %d more days", l.Level, l.Fresh, int(l.Days))
	}
	return b.String()
}

// Summary is the whole state in words: every day of the week, then the reserve.
func Summary(r *question.Readiness) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Laynot Daily Challenge: %d of the next %d days are approved\n", r.Approved(), len(r.Days))
	for i, d := range r.Days {
		fmt.Fprintf(&b, "\n• %s: %s", dayName(i, d.Day), dayState(d))
	}
	return b.String() + "\n\nFresh daily questions not scheduled yet:\n" + reserveLines(r)
}
