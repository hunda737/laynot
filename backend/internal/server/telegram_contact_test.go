package server

import (
	"context"
	"net/http/httptest"
	"sync"
	"testing"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/config"
)

const contactPath = "/v1/internal/telegram/contact"

type meBody struct {
	ID          int64   `json:"id"`
	DisplayName string  `json:"displayName"`
	Phone       *string `json:"phone"`
	Adult       bool    `json:"adult"`
}

func contact(tgID int64, phone string) map[string]any {
	return map[string]any{"telegramId": tgID, "phone": phone}
}

func (e *env) shareContact(tgID int64, phone string) string {
	e.t.Helper()
	var out struct {
		Status string `json:"status"`
	}
	e.must(200, "POST", contactPath, botAPISecret, contact(tgID, phone), &out)
	return out.Status
}

func (e *env) contactFails(want int, code string, tgID int64, phone string) {
	e.t.Helper()
	var body apiErr
	e.must(want, "POST", contactPath, botAPISecret, contact(tgID, phone), &body)
	if body.Error.Code != code {
		e.t.Fatalf("code %q, want %q", body.Error.Code, code)
	}
}

func (e *env) me(token string) meBody {
	e.t.Helper()
	var m meBody
	e.must(200, "GET", "/v1/me", token, nil, &m)
	return m
}

func (e *env) countUsers() int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM users`).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func TestTelegramContactLinksTheCurrentAccount(t *testing.T) {
	e := newEnv(t)
	tg := e.telegramLogin(2001, "Sara")
	e.must(200, "PATCH", "/v1/me", tg.AccessToken, map[string]any{"adult": true}, nil)

	if got := e.shareContact(2001, "251922100001"); got != "linked" { // Telegram often leaves out the +
		t.Fatalf("status %q", got)
	}
	m := e.me(tg.AccessToken) // the same token still works: no new session, no new account
	if m.ID != tg.User.ID || m.Phone == nil || *m.Phone != "+251922100001" || !m.Adult {
		t.Fatalf("me: %+v", m)
	}
	var verified bool
	if err := e.pool.QueryRow(context.Background(),
		`SELECT phone_verified_at IS NOT NULL FROM users WHERE id = $1`, m.ID).Scan(&verified); err != nil || !verified {
		t.Fatalf("phone_verified_at not set (%v)", err)
	}
	if got := e.shareContact(2001, "+251922100001"); got != "already_linked" {
		t.Fatalf("repeat: %q", got)
	}
	if n := e.countUsers(); n != 1 {
		t.Fatalf("%d users, want 1", n)
	}
}

func TestTelegramPhoneIsFinalButNameAndAgeAreNot(t *testing.T) {
	e := newEnv(t)
	tg := e.telegramLogin(2002, "Sara")
	e.shareContact(2002, "0922100002")

	e.contactFails(409, "phone_locked", 2002, "0922100003")
	var body apiErr
	e.must(409, "POST", "/v1/me/phone/request", tg.AccessToken, map[string]string{"phone": "0922100003"}, &body)
	if body.Error.Code != "phone_locked" || e.codes.code("+251922100003") != "" {
		t.Fatalf("request: %q", body.Error.Code)
	}

	e.must(200, "PATCH", "/v1/me", tg.AccessToken, map[string]any{"displayName": "Sari", "adult": true}, nil)
	e.must(200, "PATCH", "/v1/me", tg.AccessToken, map[string]any{"adult": false}, nil)
	again := e.telegramLogin(2002, "Sara") // the Telegram name must not overwrite the chosen one
	if m := e.me(again.AccessToken); m.DisplayName != "Sari" || m.Adult || *m.Phone != "+251922100002" {
		t.Fatalf("me: %+v", m)
	}
}

func TestPhoneLockAppliesToACodeRequestedEarlier(t *testing.T) {
	e := newEnv(t)
	tg := e.telegramLogin(2003, "Sara")
	e.must(204, "POST", "/v1/me/phone/request", tg.AccessToken, map[string]string{"phone": "0922100004"}, nil)
	e.shareContact(2003, "0922100005")
	var body apiErr
	e.must(409, "POST", "/v1/me/phone/verify", tg.AccessToken,
		map[string]string{"phone": "0922100004", "code": e.codes.code("+251922100004")}, &body)
	if body.Error.Code != "phone_locked" {
		t.Fatalf("code %q", body.Error.Code)
	}
}

func TestTelegramContactMergesIntoThePhoneAccount(t *testing.T) {
	e := newEnv(t)
	phoneAcc := e.phoneLogin("0922100006")
	tg := e.telegramLogin(2004, "Dawit")
	e.must(200, "PATCH", "/v1/me", tg.AccessToken, map[string]any{"adult": true}, nil)

	if got := e.shareContact(2004, "0922100006"); got != "merged" {
		t.Fatalf("status %q", got)
	}
	// The app's old session ends; signing in with Telegram again reaches the merged account.
	e.must(401, "GET", "/v1/me", tg.AccessToken, nil, nil)
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": tg.RefreshToken}, nil)
	again := e.telegramLogin(2004, "Dawit")
	m := e.me(again.AccessToken)
	if m.ID != phoneAcc.User.ID || !m.Adult || m.DisplayName != "Dawit" || *m.Phone != "+251922100006" {
		t.Fatalf("merged: %+v", m)
	}
	if got := e.shareContact(2004, "0922100006"); got != "already_linked" { // Telegram delivers twice
		t.Fatalf("repeat: %q", got)
	}
}

func TestTelegramContactRefusals(t *testing.T) {
	e := newEnv(t)
	e.telegramLogin(2005, "Sara")
	liya := e.telegramLogin(2006, "Liya")
	e.shareContact(2005, "0922100007")

	e.contactFails(409, "phone_in_use", 2006, "0922100007")
	e.contactFails(400, "phone_invalid", 2006, "+14155550100")
	e.contactFails(409, "phone_in_use", 2999, "0922100007")
	e.contactFails(400, "phone_invalid", 2999, "+14155550100")
	e.contactFails(400, "telegram_id_invalid", 0, "0922100008")
	if n := e.countUsers(); n != 2 {
		t.Fatalf("%d users: a refused contact must not create an account", n)
	}

	// The app's own token is not the bot's secret.
	for _, token := range []string{"", "wrong", liya.AccessToken} {
		e.must(401, "POST", contactPath, token, contact(2006, "0922100008"), nil)
	}
	if m := e.me(liya.AccessToken); m.Phone != nil {
		t.Fatalf("phone was set: %+v", m)
	}

	if _, err := e.pool.Exec(context.Background(), `UPDATE users SET status = 'banned' WHERE id = $1`, liya.User.ID); err != nil {
		t.Fatal(err)
	}
	e.contactFails(403, "banned", 2006, "0922100008")
}

func TestTelegramContactBeforeTheAppIsOpened(t *testing.T) {
	e := newEnv(t)
	body := contact(2020, "0922100020")
	body["firstName"], body["lastName"], body["languageCode"] = "Hana", "Tesfaye", "am"
	var out struct {
		Status string `json:"status"`
	}
	e.must(200, "POST", contactPath, botAPISecret, body, &out)
	if out.Status != "linked" {
		t.Fatalf("status %q", out.Status)
	}
	// Opening the app afterwards signs in to that same account, phone included.
	sess := e.telegramLogin(2020, "Hana")
	if m := e.me(sess.AccessToken); m.DisplayName != "Hana Tesfaye" || m.Phone == nil || *m.Phone != "+251922100020" || sess.IsNew {
		t.Fatalf("me: %+v, new: %v", m, sess.IsNew)
	}

	// Someone who already has an account under that number (no Telegram on it) gets that account.
	old := e.phoneLogin("0922100021")
	if got := e.shareContact(2021, "0922100021"); got != "merged" {
		t.Fatalf("status %q", got)
	}
	if m := e.me(e.telegramLogin(2021, "Liya").AccessToken); m.ID != old.User.ID {
		t.Fatalf("signed in to %d, want %d", m.ID, old.User.ID)
	}
}

func TestTelegramPhones(t *testing.T) {
	e := newEnv(t)
	const path = "/v1/internal/telegram/phones"
	e.telegramLogin(2030, "No phone")
	e.shareContact(2031, "0922100031")
	var out struct {
		WithPhone []int64 `json:"withPhone"`
	}
	ask := func(ids ...int64) map[string]any { return map[string]any{"telegramIds": ids} }
	e.must(200, "POST", path, botAPISecret, ask(2030, 2031, 2032), &out)
	if len(out.WithPhone) != 1 || out.WithPhone[0] != 2031 {
		t.Fatalf("with phone: %v", out.WithPhone)
	}
	e.must(401, "POST", path, "", ask(2031), nil)
	e.must(400, "POST", path, botAPISecret, ask(make([]int64, 501)...), nil)
}

func TestTelegramContactIsOffWithoutASecret(t *testing.T) {
	e := newEnv(t)
	cfg := &config.Config{JWTSecret: []byte("test-secret-test-secret-test-secret!"), DailyTZ: eat, RateLimit: 1000}
	srv := httptest.NewServer(New(e.pool, cfg, NewDeps(e.pool, cfg, auth.ConsoleSender{})))
	defer srv.Close()
	e.srv = srv
	e.must(503, "POST", contactPath, "", contact(1, "0922100009"), nil)
}

func TestTelegramContactsAtTheSameTime(t *testing.T) {
	e := newEnv(t)
	e.telegramLogin(2010, "A")
	e.telegramLogin(2011, "B")
	codes := make([]int, 6)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = e.call("POST", contactPath, botAPISecret, contact(2010+int64(i%2), "0922100010"), nil)
		}()
	}
	wg.Wait()
	var ok, conflict int
	for _, c := range codes {
		switch c {
		case 200:
			ok++
		case 409:
			conflict++
		}
	}
	if ok != 3 || conflict != 3 { // one player wins every time, the other never does
		t.Fatalf("statuses %v", codes)
	}
}
