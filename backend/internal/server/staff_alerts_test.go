package server

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/staffalert"
)

type fakeAlerts struct {
	to   []int64
	text []string
	fail func(id int64) error
}

func (f *fakeAlerts) SendMessage(_ context.Context, id int64, text string) error {
	if f.fail != nil {
		if err := f.fail(id); err != nil {
			return err
		}
	}
	f.to, f.text = append(f.to, id), append(f.text, text)
	return nil
}

// take returns what was sent since the last call.
func (f *fakeAlerts) take() ([]int64, string) {
	to, text := f.to, strings.Join(f.text, "\n---\n")
	f.to, f.text = nil, nil
	return to, text
}

type alertEnv struct {
	*env
	out    *fakeAlerts
	alerts *staffalert.Service
	ed     string // the editor's token (Telegram id 5001)
}

func newAlertEnv(t *testing.T) *alertEnv {
	e := newEnv(t)
	e.seed()
	a := &alertEnv{env: e, out: &fakeAlerts{}, ed: e.editor(t, 5001)}
	a.alerts = staffalert.NewService(e.pool, e.deps.Questions, a.out, e.cfg.AdminTelegramIDs, eat)
	a.alerts.SetClock(e.now)
	return a
}

func (a *alertEnv) run() {
	a.t.Helper()
	if err := a.alerts.Run(context.Background()); err != nil {
		a.t.Fatal(err)
	}
}

// at moves the clock to an hour of the env's day (offset in days), Addis Ababa time.
func (a *alertEnv) at(day, hour int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.clock = time.Date(2026, 11, 26+day, hour, 0, 0, 0, eat)
}

func (a *alertEnv) setsInDB() (n int) {
	if err := a.pool.QueryRow(context.Background(), `SELECT count(*) FROM daily_sets`).Scan(&n); err != nil {
		a.t.Fatal(err)
	}
	return n
}

func TestStaffAreRemindedOfUnapprovedDaysOncePerSlot(t *testing.T) {
	a := newAlertEnv(t)

	a.at(0, 8)
	a.run()
	if to, _ := a.out.take(); len(to) != 0 {
		t.Fatalf("sent before 09:00: %v", to)
	}
	a.at(0, 9)
	a.run()
	to, text := a.out.take()
	if !slices.Equal(to, []int64{5001}) || !strings.Contains(text, "Today, Thu 26 Nov: nothing picked") ||
		!strings.Contains(text, "Tomorrow, Fri 27 Nov") || !strings.Contains(text, "Sat 28 Nov") || strings.Contains(text, "29 Nov") {
		t.Fatalf("to %v: %s", to, text)
	}
	a.run()
	a.at(0, 17)
	a.run()
	if to, _ := a.out.take(); len(to) != 0 {
		t.Fatal("the morning reminder went out twice")
	}
	if n := a.setsInDB(); n != 0 {
		t.Fatalf("reminding built %d days", n)
	}

	// The evening one is about today and tomorrow only.
	a.ed = a.editor(t, 5001) // the first token has expired by now
	a.approvedDay(t, a.ed, "2026-11-26")
	put(a.env, a.ed, "2026-11-27", a.mixIDs(t, a.ed, "2026-11-27", 10)[:6], 200, nil)
	a.at(0, 18)
	a.run()
	_, text = a.out.take()
	if !strings.Contains(text, "Tomorrow, Fri 27 Nov: draft, 6 of 10 picked") || strings.Contains(text, "Today") || strings.Contains(text, "28 Nov") {
		t.Fatalf("evening: %s", text)
	}

	// A new day, a new reminder.
	a.at(1, 9)
	a.run()
	if to, _ := a.out.take(); len(to) != 1 {
		t.Fatalf("next morning: %v", to)
	}
}

func TestNoReminderWhenTheDaysAreApproved(t *testing.T) {
	a := newAlertEnv(t)
	for _, d := range []string{"2026-11-26", "2026-11-27", "2026-11-28"} {
		a.approvedDay(t, a.ed, d)
	}
	for _, hour := range []int{9, 18} {
		a.at(0, hour)
		a.run()
	}
	if to, text := a.out.take(); len(to) != 0 {
		t.Fatalf("sent to %v: %s", to, text)
	}
}

func TestOnlyActiveStaffAreReminded(t *testing.T) {
	a := newAlertEnv(t)
	a.telegramLogin(5002, "Player")
	banned := a.telegramLogin(5003, "Banned editor")
	a.promote(banned.User.ID, "editor")
	admin := a.telegramLogin(5004, "Admin")
	a.promote(admin.User.ID, "admin")
	listedBanned := a.telegramLogin(5006, "Listed but banned")
	a.exec(`UPDATE users SET status = 'banned' WHERE id IN ($1, $2)`, banned.User.ID, listedBanned.User.ID)
	a.exec(`INSERT INTO users (phone, role) VALUES ('+251933200004', 'admin')`) // no Telegram
	a.cfg.AdminTelegramIDs[5005] = true                                         // hasn't signed in yet
	a.cfg.AdminTelegramIDs[5006] = true

	a.at(0, 9)
	a.run()
	if to, _ := a.out.take(); !slices.Equal(to, []int64{5001, 5004, 5005}) {
		t.Fatalf("reminded %v", to)
	}
}

func TestAReminderNobodyGotIsTriedAgain(t *testing.T) {
	a := newAlertEnv(t)
	a.at(0, 9)
	a.out.fail = func(int64) error { return errors.New("network error") }
	if err := a.alerts.Run(context.Background()); err == nil {
		t.Fatal("the failure was not reported")
	}
	a.out.fail = nil
	a.run()
	if to, _ := a.out.take(); len(to) != 1 {
		t.Fatalf("after the network came back: %v", to)
	}

	// Someone who blocked the bot won't unblock it in ten minutes: not tried again today.
	a.at(1, 9)
	a.out.fail = func(int64) error { return auth.ErrChatUnavailable }
	a.run()
	a.out.fail = nil
	a.run()
	if to, _ := a.out.take(); len(to) != 0 {
		t.Fatalf("a blocked chat was tried again: %v", to)
	}
}

func TestTwoServersSendOneReminder(t *testing.T) {
	a := newAlertEnv(t)
	a.at(0, 9)
	other := &fakeAlerts{}
	second := staffalert.NewService(a.pool, a.deps.Questions, other, nil, eat)
	second.SetClock(a.now)
	a.run()
	if err := second.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(a.out.to)+len(other.to) != 1 {
		t.Fatalf("sent %v and %v", a.out.to, other.to)
	}
}

func TestLowReserveIsMentionedOnceAWeek(t *testing.T) {
	a := newAlertEnv(t)
	for _, d := range []string{"2026-11-26", "2026-11-27", "2026-11-28"} {
		a.approvedDay(t, a.ed, d)
	}
	// Leave 8 fresh hard questions (4 days), and count one used 90 days ago as fresh again.
	a.exec(`UPDATE questions SET last_daily_day = '2026-11-01' WHERE daily_eligible AND difficulty = 'hard'`)
	a.exec(`UPDATE questions SET last_daily_day = CASE WHEN n = 1 THEN '2026-08-28'::date END FROM (
		SELECT q.id, row_number() OVER (ORDER BY q.ord) AS n FROM questions q WHERE q.daily_eligible AND q.difficulty = 'hard'
			AND NOT EXISTS (SELECT 1 FROM daily_sets d WHERE d.items @> jsonb_build_array(jsonb_build_object('questionId', q.id)))) x
		WHERE x.id = questions.id AND n <= 8`)
	sets := a.setsInDB()

	a.at(0, 9)
	a.run()
	to, text := a.out.take()
	if len(to) != 1 || !strings.Contains(text, "running low") || !strings.Contains(text, "hard: 8 left, enough for 4 more days") {
		t.Fatalf("to %v: %s", to, text)
	}
	a.at(6, 9)
	a.run()
	if _, text := a.out.take(); strings.Contains(text, "running low") {
		t.Fatal("repeated within a week")
	}
	a.at(7, 9)
	a.run()
	if _, text := a.out.take(); !strings.Contains(text, "running low") {
		t.Fatal("not repeated after a week")
	}
	if n := a.setsInDB(); n != sets {
		t.Fatalf("%d sets, had %d", n, sets)
	}
}
