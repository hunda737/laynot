package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"laynot/backend/internal/user"
)

const goodPass = "coffee-ceremony-7"

func (e *env) fails(want int, code, method, path, token string, body any) {
	e.t.Helper()
	var out apiErr
	e.must(want, method, path, token, body, &out)
	if out.Error.Code != code {
		e.t.Fatalf("%s %s: code %q, want %q", method, path, out.Error.Code, code)
	}
}

func creds(name, pass string) map[string]string {
	return map[string]string{"username": name, "password": pass}
}

func (e *env) passLogin(name, pass string) session {
	e.t.Helper()
	var s session
	e.must(200, "POST", "/v1/auth/password", "", creds(name, pass), &s)
	return s
}

// firstAdmin makes the account `laynot set-password admin` makes, and signs in to it.
func (e *env) firstAdmin() session {
	e.t.Helper()
	if _, created, err := e.deps.Users.SetPasswordCLI(context.Background(), "Admin", goodPass, 0); err != nil || !created {
		e.t.Fatalf("created %v, %v", created, err)
	}
	return e.passLogin("admin", goodPass)
}

func TestPasswordSignIn(t *testing.T) {
	e := newEnv(t)
	admin := e.firstAdmin()
	const path = "/v1/auth/password"
	e.must(200, "GET", "/v1/admin/users", admin.AccessToken, nil, nil)
	e.passLogin(" ADMIN ", goodPass)

	// Every refusal is the same answer.
	for _, c := range [][2]string{{"admin", "wrong-password"}, {"nobody", goodPass}, {"not a name!", goodPass}, {"admin", ""}, {"admin", strings.Repeat("x", 5000)}} {
		e.fails(401, "login_invalid", "POST", path, "", creds(c[0], c[1]))
	}

	// The hash never leaves the server.
	var raw json.RawMessage
	for _, p := range []string{"/v1/me", "/v1/admin/users"} {
		e.must(200, "GET", p, admin.AccessToken, nil, &raw)
		if s := string(raw); strings.Contains(s, "pbkdf2") || strings.Contains(strings.ToLower(s), "hash") || !strings.Contains(s, `"username":"admin"`) {
			t.Fatalf("%s: %s", p, s)
		}
	}

	// The command resets a forgotten password, and ends the sessions.
	const next = "another-good-one-8"
	id, created, err := e.deps.Users.SetPasswordCLI(t.Context(), "admin", next, 0)
	if err != nil || created || id != admin.User.ID {
		t.Fatalf("reset: %d %v %v", id, created, err)
	}
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": admin.RefreshToken}, nil)
	e.fails(401, "login_invalid", "POST", path, "", creds("admin", goodPass))
	e.passLogin("admin", next)

	// It refuses a player's account, someone else's username and a missing account.
	player := e.phoneLogin("0944300009")
	for _, c := range []struct {
		name string
		id   int64
	}{{"player", player.User.ID}, {"admin", player.User.ID}, {"ghost", 999999}} {
		if _, _, err := e.deps.Users.SetPasswordCLI(t.Context(), c.name, goodPass, c.id); err == nil {
			t.Fatalf("%s for user %d was allowed", c.name, c.id)
		}
	}
}

func TestPasswordGuessingIsSlowedDown(t *testing.T) {
	e := newEnv(t)
	e.firstAdmin()
	const path = "/v1/auth/password"
	for range 4 {
		e.fails(401, "login_invalid", "POST", path, "", creds("admin", "wrong-password"))
	}
	e.passLogin("admin", goodPass) // a good sign-in clears the count
	for range 5 {
		e.fails(401, "login_invalid", "POST", path, "", creds("admin", "wrong-password"))
	}
	e.fails(429, "rate_limited", "POST", path, "", creds("admin", goodPass))
	if _, err := e.deps.Users.LoginPassword(t.Context(), "admin", goodPass, "203.0.113.9", ""); err != nil {
		t.Fatalf("another address is held up too: %v", err)
	}
	e.exec(`UPDATE staff_login_failures SET created_at = created_at - interval '16 minutes'`)
	e.passLogin("admin", goodPass)

	// One address trying many names, and many addresses trying one name.
	e.exec(`INSERT INTO staff_login_failures (username, ip) SELECT 'name' || n, '203.0.113.1' FROM generate_series(1, 20) n`)
	e.exec(`INSERT INTO staff_login_failures (username, ip) SELECT 'admin', '198.51.100.' || n FROM generate_series(1, 50) n`)
	for _, c := range [][2]string{{"fresh", "203.0.113.1"}, {"admin", "203.0.113.2"}} {
		if _, err := e.deps.Users.LoginPassword(t.Context(), c[0], goodPass, c[1], ""); err == nil || !strings.Contains(err.Error(), "rate_limited") {
			t.Fatalf("%v: %v", c, err)
		}
	}

	// Tries sent together can't slip past the limit.
	e.exec(`DELETE FROM staff_login_failures`)
	results := make(chan error, 12)
	for range 12 {
		go func() {
			_, err := e.deps.Users.LoginPassword(context.Background(), "admin", "wrong-password", "203.0.113.3", "")
			results <- err
		}()
	}
	checked := 0
	for range 12 {
		if err := <-results; err != nil && strings.Contains(err.Error(), "login_invalid") {
			checked++
		}
	}
	if checked != 5 {
		t.Fatalf("%d of 12 passwords sent together were checked, want 5", checked)
	}
}

func TestStaffLoginsManagedByAdmins(t *testing.T) {
	e := newEnv(t)
	admin := e.firstAdmin()
	editor := e.phoneLogin("0944300001")
	other := e.phoneLogin("0944300002")
	player := e.phoneLogin("0944300003")
	e.promote(editor.User.ID, "editor")
	e.promote(other.User.ID, "editor")
	login := func(id int64) string { return "/v1/admin/users/" + itoa(id) + "/login" }
	const editorPass = "red-green-yellow"

	e.fails(403, "forbidden", "PUT", login(other.User.ID), editor.AccessToken, creds("other", editorPass))
	e.fails(403, "forbidden", "DELETE", login(admin.User.ID), editor.AccessToken, nil)
	e.fails(409, "not_staff", "PUT", login(player.User.ID), admin.AccessToken, creds("player", editorPass))
	e.fails(400, "self_edit", "PUT", login(admin.User.ID), admin.AccessToken, creds("admin", editorPass))
	e.fails(400, "self_edit", "DELETE", login(admin.User.ID), admin.AccessToken, nil)
	e.fails(404, "not_found", "PUT", login(999999), admin.AccessToken, creds("ghost", editorPass))
	e.fails(400, "username_invalid", "PUT", login(editor.User.ID), admin.AccessToken, creds("a b", editorPass))
	for _, weak := range []string{"short", "password123", "Hanna12345", "aaaaaaaaaaaa", strings.Repeat("long", 40)} {
		e.fails(400, "password_weak", "PUT", login(editor.User.ID), admin.AccessToken, creds("hanna", weak))
	}

	var u user.User
	e.must(200, "PUT", login(editor.User.ID), admin.AccessToken, creds("Hanna", editorPass), &u)
	if u.Username == nil || *u.Username != "hanna" {
		t.Fatalf("username %v", u.Username)
	}
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": editor.RefreshToken}, nil)
	e.fails(409, "username_taken", "PUT", login(other.User.ID), admin.AccessToken, creds("HANNA", editorPass))
	s := e.passLogin("hanna", editorPass)
	e.must(200, "GET", "/v1/admin/questions", s.AccessToken, nil, nil)
	e.fails(403, "forbidden", "GET", "/v1/admin/users", s.AccessToken, nil)

	// A ban stops the login and unbanning brings it back; a demotion or a removal takes it away.
	patch := func(id int64, body map[string]string) {
		t.Helper()
		e.must(200, "PATCH", "/v1/admin/users/"+itoa(id), admin.AccessToken, body, nil)
	}
	refused := func(name string) {
		t.Helper()
		e.fails(401, "login_invalid", "POST", "/v1/auth/password", "", creds(name, editorPass))
	}
	patch(editor.User.ID, map[string]string{"status": "banned"})
	refused("hanna")
	patch(editor.User.ID, map[string]string{"status": "active"})
	e.passLogin("hanna", editorPass)
	patch(editor.User.ID, map[string]string{"role": "player"})
	refused("hanna")
	patch(editor.User.ID, map[string]string{"role": "editor"})
	refused("hanna")
	e.must(200, "PUT", login(other.User.ID), admin.AccessToken, creds("hanna", editorPass), nil) // the name is free again
	s = e.passLogin("hanna", editorPass)
	e.must(200, "DELETE", login(other.User.ID), admin.AccessToken, nil, nil)
	refused("hanna")
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, nil)
}

func TestChangingYourOwnPassword(t *testing.T) {
	e := newEnv(t)
	const path = "/v1/me/password"
	const next = "a-brand-new-one-9"
	player := e.phoneLogin("0944300003")
	e.fails(403, "forbidden", "PUT", path, player.AccessToken, map[string]string{"username": "me", "newPassword": next})

	// Someone who signed in with a code sets a first one without a current password.
	editor := e.phoneLogin("0944300001")
	e.promote(editor.User.ID, "editor")
	var s session
	e.must(200, "PUT", path, editor.AccessToken, map[string]string{"username": "hanna", "newPassword": goodPass}, &s)

	elsewhere := e.passLogin("hanna", goodPass)
	e.fails(400, "password_wrong", "PUT", path, s.AccessToken, map[string]string{"newPassword": next})
	e.fails(400, "password_wrong", "PUT", path, s.AccessToken, map[string]string{"currentPassword": "nope", "newPassword": next})
	e.fails(400, "password_weak", "PUT", path, s.AccessToken, map[string]string{"currentPassword": goodPass, "newPassword": "short"})
	e.must(200, "PUT", path, s.AccessToken, map[string]string{"currentPassword": goodPass, "newPassword": next}, &s)

	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": elsewhere.RefreshToken}, nil)
	e.must(200, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, nil)
	e.fails(401, "login_invalid", "POST", "/v1/auth/password", "", creds("hanna", goodPass))
	e.passLogin("hanna", next)
}

func TestLoginFollowsTheAccount(t *testing.T) {
	e := newEnv(t)
	// Telegram staff with a login shares a phone that has its own account: the login moves there.
	owner := e.phoneLogin("0944300001")
	tg := e.telegramLogin(7001, "Hanna")
	e.promote(tg.User.ID, "editor")
	if _, _, err := e.deps.Users.SetPasswordCLI(t.Context(), "hanna", goodPass, tg.User.ID); err != nil {
		t.Fatal(err)
	}
	if got := e.shareContact(7001, "0944300001"); got != "merged" {
		t.Fatalf("share: %s", got)
	}
	s := e.passLogin("hanna", goodPass)
	if s.User.ID != owner.User.ID {
		t.Fatalf("signed in to %d, want %d", s.User.ID, owner.User.ID)
	}
	e.must(204, "DELETE", "/v1/me", s.AccessToken, nil, nil)
	e.fails(401, "login_invalid", "POST", "/v1/auth/password", "", creds("hanna", goodPass))
	var left int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM staff_logins`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d logins left (%v)", left, err)
	}
}
