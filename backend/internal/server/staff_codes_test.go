package server

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync"
	"testing"

	"laynot/backend/internal/config"
)

// newStaffEnv is a server where the bot delivers codes, as in prod.
func newStaffEnv(t *testing.T) *env {
	e := newEnv(t)
	e.cfg.LoginCodes = config.LoginCodesTelegram
	return e
}

func (e *env) sentTo() []int64 {
	e.codes.mu.Lock()
	defer e.codes.mu.Unlock()
	return slices.Clone(e.codes.sent)
}

// answer is a call's status and body as text, to compare what a caller can see.
func (e *env) answer(path string, body any) string {
	e.t.Helper()
	var raw json.RawMessage
	status := e.call("POST", path, "", body, &raw)
	return fmt.Sprintf("%d %s", status, raw)
}

func TestStaffSignInWithACodeFromTheBot(t *testing.T) {
	e := newStaffEnv(t)
	e.cfg.AdminTelegramIDs[3002] = true
	e.cfg.AdminPhones["0933100003"] = true

	editor := e.telegramLogin(3001, "Editor")
	e.shareContact(3001, "0933100001")
	e.promote(editor.User.ID, "editor")

	e.telegramLogin(3002, "Admin by id")
	e.shareContact(3002, "0933100002")
	e.telegramLogin(3003, "Admin by phone")
	e.shareContact(3003, "0933100003")

	for i, want := range []string{"editor", "admin", "admin"} {
		s := e.phoneLogin(fmt.Sprintf("093310000%d", i+1))
		if s.User.Role != want || s.IsNew || s.User.Telegram == nil || s.User.Telegram.ID != int64(3001+i) {
			t.Errorf("staff %d: %+v", i, s)
		}
	}
	if got := e.sentTo(); !slices.Equal(got, []int64{3001, 3002, 3003}) {
		t.Errorf("codes went to %v", got)
	}
}

func TestOnlyStaffGetCodesAndNobodyCanTell(t *testing.T) {
	e := newStaffEnv(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := e.pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	staff := e.telegramLogin(3101, "Staff")
	e.shareContact(3101, "0933200001")
	e.promote(staff.User.ID, "admin")
	e.telegramLogin(3102, "Player")
	e.shareContact(3102, "0933200002")
	banned := e.telegramLogin(3103, "Banned")
	e.shareContact(3103, "0933200003")
	e.promote(banned.User.ID, "editor")
	exec(`UPDATE users SET status = 'banned' WHERE id = $1`, banned.User.ID)
	exec(`INSERT INTO users (phone, role) VALUES ('+251933200004', 'admin')`) // no Telegram: nowhere to send
	users := e.countUsers()

	// Everything the endpoints say about the staff phone, they say about the others.
	probe := func(phone string) []string {
		body := map[string]string{"phone": phone}
		guess := map[string]string{"phone": phone, "code": "000000"}
		out := []string{e.answer("/v1/auth/otp/request", body), e.answer("/v1/auth/otp/request", body)}
		for range 6 { // five wrong guesses, then "too many"
			out = append(out, e.answer("/v1/auth/otp/verify", guess))
		}
		return out
	}
	want := probe("0933200001")
	if want[0] != "204 " {
		t.Fatalf("request: %q", want[0])
	}
	for _, phone := range []string{"0933200002", "0933200003", "0933200004", "0933200009"} {
		if got := probe(phone); !slices.Equal(got, want) {
			t.Errorf("%s stands out:\n got %q\nwant %q", phone, got, want)
		}
	}
	if got := e.sentTo(); !slices.Equal(got, []int64{3101}) {
		t.Errorf("codes went to %v", got)
	}
	if n := e.countUsers(); n != users {
		t.Errorf("%d users, want %d", n, users)
	}
}

// Even with the right code, a phone that stops being staff's (or never was) signs nobody in.
func TestTheRightCodeIsNotEnoughWithoutBeingStaff(t *testing.T) {
	e := newStaffEnv(t)
	s := e.telegramLogin(3201, "Staff")
	e.shareContact(3201, "0933300001")
	e.promote(s.User.ID, "editor")
	e.must(204, "POST", "/v1/auth/otp/request", "", map[string]string{"phone": "0933300001"}, nil)
	e.promote(s.User.ID, "player")
	var body apiErr
	e.must(400, "POST", "/v1/auth/otp/verify", "",
		map[string]string{"phone": "0933300001", "code": e.codes.code("+251933300001")}, &body)
	if body.Error.Code != "otp_invalid" {
		t.Fatalf("code %q", body.Error.Code)
	}
}

func TestPhoneLinkingByCodeIsOffWhenTheBotSendsCodes(t *testing.T) {
	e := newStaffEnv(t)
	s := e.telegramLogin(3301, "Player")
	for path, body := range map[string]map[string]string{
		"/v1/me/phone/request": {"phone": "0933400001"},
		"/v1/me/phone/verify":  {"phone": "0933400001", "code": "123456"},
	} {
		var out apiErr
		e.must(403, "POST", path, s.AccessToken, body, &out)
		if out.Error.Code != "phone_codes_off" {
			t.Errorf("%s: %q", path, out.Error.Code)
		}
	}
}

func TestCodeRequestsAtTheSameTimeSendOne(t *testing.T) {
	e := newStaffEnv(t)
	s := e.telegramLogin(3401, "Staff")
	e.shareContact(3401, "0933500001")
	e.promote(s.User.ID, "admin")
	codes := make([]int, 8)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = e.call("POST", "/v1/auth/otp/request", "", map[string]string{"phone": "0933500001"}, nil)
		}()
	}
	wg.Wait()
	slices.Sort(codes)
	if codes[0] != 204 || codes[1] != 429 || len(e.sentTo()) != 1 {
		t.Fatalf("statuses %v, sent %v", codes, e.sentTo())
	}
}

// Someone who shared their phone before it was listed becomes admin the next time they open the app.
func TestAdminPhonesApplyOnTelegramSignIn(t *testing.T) {
	e := newStaffEnv(t)
	e.telegramLogin(3501, "Later admin")
	e.shareContact(3501, "0933600001")
	e.cfg.AdminPhones["+251933600001"] = true
	if s := e.telegramLogin(3501, "Later admin"); s.User.Role != "admin" {
		t.Fatalf("role %q", s.User.Role)
	}
}
