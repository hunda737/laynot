package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/config"
	"laynot/backend/internal/question"
	"laynot/backend/internal/testutil"
)

const (
	botToken     = "123456:TEST-token"
	botAPISecret = "test-bot-secret-test-bot-secret-0123"
)

var eat = time.FixedZone("EAT", 3*60*60)

// --- harness ---------------------------------------------------------------------------------

type fakeCodes struct {
	mu   sync.Mutex
	last map[string]string
	sent []int64 // the Telegram id each code went to
}

func (f *fakeCodes) SendCode(_ context.Context, phone string, telegramID int64, code string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, telegramID)
	f.last[phone] = code
	return nil
}

func (f *fakeCodes) code(phone string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.last[phone]
}

type env struct {
	t     *testing.T
	pool  *pgxpool.Pool
	srv   *httptest.Server
	codes *fakeCodes
	cfg   *config.Config
	deps  *Deps
	mu    sync.Mutex
	clock time.Time
}

func newEnv(t *testing.T) *env {
	t.Helper()
	pool := testutil.Pool(t)
	cfg := &config.Config{
		Env: "dev", JWTSecret: []byte("test-secret-test-secret-test-secret!"), BotToken: botToken, BotAPISecret: botAPISecret,
		AdminTelegramIDs: map[int64]bool{}, AdminPhones: map[string]bool{},
		DailyTZ: eat, RateLimit: 10_000, LoginCodes: config.LoginCodesConsole,
	}
	e := &env{t: t, pool: pool, codes: &fakeCodes{last: map[string]string{}}, cfg: cfg,
		clock: time.Date(2026, 11, 26, 9, 0, 0, 0, eat)}
	deps := NewDeps(pool, cfg, e.codes)
	e.deps = deps
	deps.SetClock(e.now)
	e.srv = httptest.NewServer(New(pool, cfg, deps))
	t.Cleanup(e.srv.Close)
	// Rooms send joins and answers on their tick, as they do when served.
	ctx, stop := context.WithCancel(context.Background())
	ticking := make(chan struct{})
	go func() { defer close(ticking); deps.Rooms.Run(ctx) }()
	t.Cleanup(func() { stop(); <-ticking })
	return e
}

func (e *env) now() time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.clock
}

func (e *env) advance(d time.Duration) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.clock = e.clock.Add(d)
}

// call sends a JSON request and decodes the JSON response into out (if non-nil). Returns the status.
func (e *env) call(method, path, token string, body, out any) int {
	e.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, e.srv.URL+path, r)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			e.t.Fatalf("%s %s: decode %q: %v", method, path, raw, err)
		}
	}
	return res.StatusCode
}

// must is call with an expected status.
func (e *env) must(want int, method, path, token string, body, out any) {
	e.t.Helper()
	var raw json.RawMessage
	if got := e.call(method, path, token, body, &raw); got != want {
		e.t.Fatalf("%s %s: status %d, want %d: %s", method, path, got, want, raw)
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			e.t.Fatal(err)
		}
	}
}

type session struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	IsNew        bool   `json:"isNew"`
	Merged       bool   `json:"merged"`
	User         struct {
		ID       int64   `json:"id"`
		Phone    *string `json:"phone"`
		Role     string  `json:"role"`
		Telegram *struct {
			ID int64 `json:"id"`
		} `json:"telegram"`
	} `json:"user"`
}

type apiErr struct {
	Error struct{ Code string } `json:"error"`
}

// backdateOTPs moves past code requests out of the one-a-minute window.
func (e *env) backdateOTPs() {
	if _, err := e.pool.Exec(context.Background(),
		`UPDATE otp_codes SET created_at = created_at - interval '2 minutes'`); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) phoneLogin(phone string) session {
	e.t.Helper()
	e.must(204, "POST", "/v1/auth/otp/request", "", map[string]string{"phone": phone}, nil)
	norm, _ := auth.NormalizePhone(phone)
	var s session
	e.must(200, "POST", "/v1/auth/otp/verify", "", map[string]string{"phone": phone, "code": e.codes.code(norm)}, &s)
	e.backdateOTPs()
	return s
}

func (e *env) telegramLogin(tgID int64, name string) session {
	e.t.Helper()
	data := auth.SignInitData(map[string]string{
		"auth_date": strconv.FormatInt(e.now().Unix(), 10),
		"user":      fmt.Sprintf(`{"id":%d,"first_name":%q,"language_code":"am"}`, tgID, name),
	}, botToken)
	var s session
	e.must(200, "POST", "/v1/auth/telegram", "", map[string]string{"initData": data}, &s)
	return s
}

func (e *env) promote(userID int64, role string) {
	if _, err := e.pool.Exec(context.Background(), `UPDATE users SET role = $2 WHERE id = $1`, userID, role); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) seed() {
	e.t.Helper()
	path := filepath.Join(testutil.ModuleRoot(e.t), "seed", "questions.json")
	if _, err := os.Stat(path); err != nil {
		e.t.Fatal(err)
	}
	if _, err := question.Seed(context.Background(), e.pool, path, false); err != nil {
		e.t.Fatal(err)
	}
}

// --- users -----------------------------------------------------------------------------------

func TestPhoneLoginAndOTPRules(t *testing.T) {
	e := newEnv(t)

	e.must(400, "POST", "/v1/auth/otp/request", "", map[string]string{"phone": "12345"}, nil)
	e.must(204, "POST", "/v1/auth/otp/request", "", map[string]string{"phone": "0911223344"}, nil)
	var errBody apiErr
	e.must(429, "POST", "/v1/auth/otp/request", "", map[string]string{"phone": "+251911223344"}, &errBody)

	// Five wrong guesses use up the code; then even the right one fails.
	code := e.codes.code("+251911223344")
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	for i := 0; i < auth.OTPMaxAttempts; i++ {
		e.must(400, "POST", "/v1/auth/otp/verify", "", map[string]string{"phone": "0911223344", "code": wrong}, nil)
	}
	e.must(429, "POST", "/v1/auth/otp/verify", "", map[string]string{"phone": "0911223344", "code": code}, nil)

	e.backdateOTPs()
	s := e.phoneLogin("0911223344")
	if !s.IsNew || s.User.Phone == nil || *s.User.Phone != "+251911223344" || s.User.Role != "player" {
		t.Fatalf("unexpected session: %+v", s)
	}
	// A used code can't be reused.
	e.must(400, "POST", "/v1/auth/otp/verify", "", map[string]string{"phone": "0911223344", "code": e.codes.code("+251911223344")}, nil)
	// Signing in again finds the same account.
	again := e.phoneLogin("+251 911 223 344")
	if again.IsNew || again.User.ID != s.User.ID {
		t.Fatalf("second login made a new account: %+v", again)
	}

	// Expired codes fail.
	e.must(204, "POST", "/v1/auth/otp/request", "", map[string]string{"phone": "0911223344"}, nil)
	if _, err := e.pool.Exec(context.Background(), `UPDATE otp_codes SET expires_at = now() - interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	e.must(400, "POST", "/v1/auth/otp/verify", "", map[string]string{"phone": "0911223344", "code": e.codes.code("+251911223344")}, nil)
}

func TestProfileAndDelete(t *testing.T) {
	e := newEnv(t)
	s := e.phoneLogin("0911000001")

	e.must(401, "GET", "/v1/me", "", nil, nil)
	e.must(401, "GET", "/v1/me", "not-a-token", nil, nil)

	var me struct {
		DisplayName string `json:"displayName"`
		Lang        string `json:"lang"`
	}
	e.must(200, "PATCH", "/v1/me", s.AccessToken, map[string]any{"displayName": "  Hana   T ", "lang": "am"}, &me)
	if me.DisplayName != "Hana T" || me.Lang != "am" {
		t.Fatalf("profile not updated: %+v", me)
	}
	e.must(400, "PATCH", "/v1/me", s.AccessToken, map[string]any{"lang": "fr"}, nil)
	e.must(400, "PATCH", "/v1/me", s.AccessToken, map[string]any{"bogus": 1}, nil)

	e.must(204, "DELETE", "/v1/me", s.AccessToken, nil, nil)
	e.must(401, "GET", "/v1/me", s.AccessToken, nil, nil)
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, nil)
	// The phone is free again: signing in makes a fresh account.
	fresh := e.phoneLogin("0911000001")
	if !fresh.IsNew || fresh.User.ID == s.User.ID {
		t.Fatalf("deleted account came back: %+v", fresh)
	}
}

func TestRefreshRotationAndReuse(t *testing.T) {
	e := newEnv(t)
	s := e.telegramLogin(7123456789, "Abebe")
	if !s.IsNew || s.User.Telegram == nil || s.User.Telegram.ID != 7123456789 {
		t.Fatalf("telegram login: %+v", s)
	}

	var s2 session
	e.must(200, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, &s2)
	if s2.RefreshToken == s.RefreshToken || s2.User.ID != s.User.ID {
		t.Fatal("refresh did not rotate")
	}
	// Replaying the old token revokes the whole family, including the new one.
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, nil)
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s2.RefreshToken}, nil)

	// A separate login (another device) is unaffected, and logout ends it.
	s3 := e.telegramLogin(7123456789, "Abebe")
	if s3.IsNew {
		t.Fatal("second telegram login made a new account")
	}
	e.must(204, "POST", "/v1/auth/logout", "", map[string]string{"refreshToken": s3.RefreshToken}, nil)
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": s3.RefreshToken}, nil)

	// Access tokens expire.
	e.advance(auth.AccessTTL + time.Minute)
	e.must(401, "GET", "/v1/me", s3.AccessToken, nil, nil)
}

func TestLinkPhone(t *testing.T) {
	e := newEnv(t)

	// A free phone attaches to the Telegram account.
	tg := e.telegramLogin(1001, "Sara")
	e.must(204, "POST", "/v1/me/phone/request", tg.AccessToken, map[string]string{"phone": "0922000001"}, nil)
	var linked session
	e.must(200, "POST", "/v1/me/phone/verify", tg.AccessToken,
		map[string]string{"phone": "0922000001", "code": e.codes.code("+251922000001")}, &linked)
	if linked.Merged || linked.User.ID != tg.User.ID || linked.User.Phone == nil {
		t.Fatalf("link: %+v", linked)
	}
	e.backdateOTPs()

	// Android account first, then the same person opens the Mini App and verifies their phone:
	// the Telegram sign-in moves onto the phone account.
	phoneAcc := e.phoneLogin("0922000002")
	tg2 := e.telegramLogin(1002, "Dawit")
	e.must(204, "POST", "/v1/me/phone/request", tg2.AccessToken, map[string]string{"phone": "0922000002"}, nil)
	var merged session
	e.must(200, "POST", "/v1/me/phone/verify", tg2.AccessToken,
		map[string]string{"phone": "0922000002", "code": e.codes.code("+251922000002")}, &merged)
	if !merged.Merged || merged.User.ID != phoneAcc.User.ID || merged.User.Telegram == nil || merged.User.Telegram.ID != 1002 {
		t.Fatalf("merge: %+v", merged)
	}
	e.must(401, "GET", "/v1/me", tg2.AccessToken, nil, nil) // the Telegram-only account is closed
	if again := e.telegramLogin(1002, "Dawit"); again.User.ID != phoneAcc.User.ID {
		t.Fatal("telegram login doesn't reach the merged account")
	}
	e.backdateOTPs()

	// A phone already tied to a Telegram account can't be taken.
	tg3 := e.telegramLogin(1003, "Liya")
	e.must(204, "POST", "/v1/me/phone/request", tg3.AccessToken, map[string]string{"phone": "0922000001"}, nil)
	var errBody apiErr
	e.must(409, "POST", "/v1/me/phone/verify", tg3.AccessToken,
		map[string]string{"phone": "0922000001", "code": e.codes.code("+251922000001")}, &errBody)
	if errBody.Error.Code != "phone_in_use" {
		t.Fatalf("code %q", errBody.Error.Code)
	}
}

func TestRolesAndBans(t *testing.T) {
	e := newEnv(t)
	admin := e.phoneLogin("0933000001")
	player := e.phoneLogin("0933000002")

	e.must(403, "GET", "/v1/admin/users", player.AccessToken, nil, nil)
	e.must(403, "GET", "/v1/admin/questions", player.AccessToken, nil, nil)
	e.promote(admin.User.ID, "admin") // takes effect on the next request, same token
	var list struct {
		Users []struct{ ID int64 } `json:"users"`
	}
	e.must(200, "GET", "/v1/admin/users?q=0933000002", admin.AccessToken, nil, &list)
	if len(list.Users) != 1 || list.Users[0].ID != player.User.ID {
		t.Fatalf("search: %+v", list)
	}
	e.must(400, "PATCH", fmt.Sprintf("/v1/admin/users/%d", admin.User.ID), admin.AccessToken, map[string]string{"role": "player"}, nil)
	e.must(200, "PATCH", fmt.Sprintf("/v1/admin/users/%d", player.User.ID), admin.AccessToken, map[string]string{"status": "banned"}, nil)
	var errBody apiErr
	e.must(403, "GET", "/v1/me", player.AccessToken, nil, &errBody)
	if errBody.Error.Code != "banned" {
		t.Fatalf("code %q", errBody.Error.Code)
	}
	e.must(401, "POST", "/v1/auth/refresh", "", map[string]string{"refreshToken": player.RefreshToken}, nil)
}

// --- questions -------------------------------------------------------------------------------

type qBody struct {
	ID      string `json:"id"`
	Status  string `json:"status"`
	Version int    `json:"version"`
}

func newQuestion() map[string]any {
	l := func(en, am string) map[string]string { return map[string]string{"en": en, "am": am} }
	return map[string]any{
		"category": "books", "difficulty": "easy",
		"text":    l("Who wrote Fikir Eske Mekabir?", "ፍቅር እስከ መቃብርን የጻፈው ማን ነው?"),
		"choices": []any{l("Haddis Alemayehu", "ሐዲስ ዓለማየሁ"), l("Be'alu Girma", "በዓሉ ግርማ"), l("Tsegaye Gebre-Medhin", "ጸጋዬ ገብረ መድኅን"), l("Abe Gubegna", "አቤ ጉበኛ")},
		"fact":    l("Published in 1958.", "በ1950 ዓ.ም. ታተመ።"),
	}
}

func TestQuestionWorkflow(t *testing.T) {
	e := newEnv(t)
	e.seed()
	admin := e.phoneLogin("0944000001")
	editor := e.phoneLogin("0944000002")
	editor2 := e.phoneLogin("0944000003")
	player := e.phoneLogin("0944000004")
	e.promote(admin.User.ID, "admin")
	e.promote(editor.User.ID, "editor")
	e.promote(editor2.User.ID, "editor")

	var cats struct {
		Categories []struct{ ID string } `json:"categories"`
	}
	e.must(200, "GET", "/v1/categories", player.AccessToken, nil, &cats)
	if len(cats.Categories) != 8 || cats.Categories[0].ID != "ethiopia" {
		t.Fatalf("categories: %+v", cats)
	}

	bad := newQuestion()
	bad["difficulty"] = "impossible"
	e.must(400, "POST", "/v1/admin/questions", editor.AccessToken, bad, nil)

	var q qBody
	e.must(201, "POST", "/v1/admin/questions", editor.AccessToken, newQuestion(), &q)
	if q.ID != "bks-101" || q.Status != "draft" {
		t.Fatalf("created: %+v", q)
	}
	path := "/v1/admin/questions/" + q.ID

	// Stale edits are refused.
	e.must(200, "PATCH", path, editor.AccessToken, map[string]any{"difficulty": "medium", "version": q.Version}, &q)
	e.must(409, "PATCH", path, editor.AccessToken, map[string]any{"difficulty": "hard", "version": q.Version - 1}, nil)

	e.must(409, "POST", path+"/approve", editor2.AccessToken, nil, nil) // still a draft
	e.must(200, "POST", path+"/submit", editor.AccessToken, nil, &q)
	e.must(403, "POST", path+"/approve", editor.AccessToken, nil, nil) // the last editor can't approve
	e.must(400, "POST", path+"/reject", editor2.AccessToken, map[string]string{}, nil)
	e.must(200, "POST", path+"/approve", editor2.AccessToken, nil, &q)
	if q.Status != "published" {
		t.Fatalf("status %s", q.Status)
	}
	// Published questions need an admin to edit.
	e.must(403, "PATCH", path, editor.AccessToken, map[string]any{"daily": true}, nil)
	e.must(200, "PATCH", path, admin.AccessToken, map[string]any{"daily": true}, nil)

	var detail struct {
		Revisions []struct{ Action string } `json:"revisions"`
	}
	e.must(200, "GET", path, editor.AccessToken, nil, &detail)
	want := []string{"edited", "approved", "submitted", "edited", "created"}
	if len(detail.Revisions) != len(want) {
		t.Fatalf("revisions: %+v", detail.Revisions)
	}
	for i, r := range detail.Revisions {
		if r.Action != want[i] {
			t.Fatalf("revision %d = %s, want %s", i, r.Action, want[i])
		}
	}

	// Practice serves only published questions, never the ones reserved for the Daily Challenge.
	var practice struct {
		Questions []struct {
			ID, Category string
		} `json:"questions"`
	}
	e.must(200, "GET", "/v1/practice?category=books&n=20", player.AccessToken, nil, &practice)
	if len(practice.Questions) != 20 {
		t.Fatalf("practice: %d", len(practice.Questions))
	}
	e.must(400, "GET", "/v1/practice?n=500", player.AccessToken, nil, nil)
	// Questions reserved for the Daily Challenge stay out of it until they are released.
	daily := map[string]bool{}
	rows, err := e.pool.Query(context.Background(), `SELECT id FROM questions WHERE daily_eligible`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		daily[id] = true
	}
	rows.Close()
	if len(daily) == 0 {
		t.Fatal("the seed bank reserves questions for the Daily Challenge")
	}
	e.must(200, "GET", "/v1/practice?n=20&level=easy", player.AccessToken, nil, &practice)
	for _, p := range practice.Questions {
		if daily[p.ID] {
			t.Fatalf("practice leaked daily question %s", p.ID)
		}
	}

	// Reports: one open report per player per question; editors resolve them.
	e.must(201, "POST", "/v1/questions/"+q.ID+"/report", player.AccessToken, map[string]string{"reason": "typo", "note": "spelling"}, nil)
	e.must(409, "POST", "/v1/questions/"+q.ID+"/report", player.AccessToken, map[string]string{"reason": "typo"}, nil)
	e.must(400, "POST", "/v1/questions/"+q.ID+"/report", player.AccessToken, map[string]string{"reason": "boring"}, nil)
	e.must(404, "POST", "/v1/questions/nope-1/report", player.AccessToken, map[string]string{"reason": "typo"}, nil)
	var reports struct {
		Reports []struct{ ID int64 } `json:"reports"`
	}
	e.must(200, "GET", "/v1/admin/reports", editor.AccessToken, nil, &reports)
	if len(reports.Reports) != 1 {
		t.Fatalf("reports: %+v", reports)
	}
	rpath := fmt.Sprintf("/v1/admin/reports/%d/resolve", reports.Reports[0].ID)
	e.must(204, "POST", rpath, editor.AccessToken, map[string]string{"status": "resolved"}, nil)
	e.must(404, "POST", rpath, editor.AccessToken, map[string]string{"status": "resolved"}, nil)

	e.must(200, "POST", path+"/retire", editor.AccessToken, nil, &q)
	if q.Status != "retired" {
		t.Fatalf("status %s", q.Status)
	}
}

// --- daily -----------------------------------------------------------------------------------

type served struct {
	Idx        int    `json:"idx"`
	Total      int    `json:"total"`
	QuestionID string `json:"questionId"`
	Difficulty string `json:"difficulty"`
	Choices    []struct {
		En string `json:"en"`
	} `json:"choices"`
}

type nextRes struct {
	Finished bool    `json:"finished"`
	Question *served `json:"question"`
	Summary  *struct {
		Score   int                     `json:"score"`
		Correct int                     `json:"correct"`
		Answers []struct{ Mark string } `json:"answers"`
	} `json:"summary"`
}

type answerRes struct {
	Mark        string `json:"mark"`
	CorrectPick int    `json:"correctPick"`
	Points      int    `json:"points"`
	ElapsedMs   int64  `json:"elapsedMs"`
	Score       int    `json:"score"`
	Finished    bool   `json:"finished"`
}

// postCSV sends a raw CSV body and decodes the import report. Returns the status.
func (e *env) postCSV(path, token, csv string) (int, question.ImportReport) {
	e.t.Helper()
	req, _ := http.NewRequest("POST", e.srv.URL+path, bytes.NewBufferString(csv))
	req.Header.Set("Content-Type", "text/csv")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var rep question.ImportReport
	_ = json.Unmarshal(raw, &rep)
	return res.StatusCode, rep
}

func TestQuestionCSVImport(t *testing.T) {
	e := newEnv(t)
	e.seed()
	editor := e.phoneLogin("0955000001")
	player := e.phoneLogin("0955000002")
	e.promote(editor.User.ID, "editor")

	const header = "category,difficulty,daily,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am\n"
	quote := func(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }
	row := func(cat, text string) string {
		return fmt.Sprintf("%s,medium,yes,%s,%s,A,ሀ,B,ለ,C,ሐ,D,መ,Fact.,እውነታ።\n", cat, quote(text), quote(text+" ማን?"))
	}
	good := header + row("books", "Import one") + row("books", "Import two") + row("football", "Import three")
	count := func() int {
		var n int
		if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM questions`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := count()

	// Players can't import.
	if status, _ := e.postCSV("/v1/admin/questions/import", player.AccessToken, good); status != 403 {
		t.Fatalf("player import: %d", status)
	}

	// A dry run reports what would happen and creates nothing.
	status, rep := e.postCSV("/v1/admin/questions/import?dryRun=true", editor.AccessToken, good)
	if status != 200 || !rep.DryRun || rep.Rows != 3 || rep.Created != 0 || len(rep.Errors) != 0 {
		t.Fatalf("dry run: %d %+v", status, rep)
	}
	if count() != before {
		t.Fatal("dry run created questions")
	}

	// One bad row (unknown category) and one repeat of an existing question: 422 and nothing is created.
	existing := ""
	if err := e.pool.QueryRow(context.Background(), `SELECT text->>'en' FROM questions LIMIT 1`).Scan(&existing); err != nil {
		t.Fatal(err)
	}
	bad := good + row("nowhere", "Import four") + row("books", strings.ToUpper(existing))
	status, rep = e.postCSV("/v1/admin/questions/import", editor.AccessToken, bad)
	if status != 422 || rep.Created != 0 || len(rep.Errors) != 2 || rep.Errors[0].Row != 5 || rep.Errors[1].Row != 6 {
		t.Fatalf("bad file: %d %+v", status, rep)
	}
	if count() != before {
		t.Fatal("a failed import created questions")
	}
	// A dry run of the same file reports the same problems with a 200.
	if status, rep = e.postCSV("/v1/admin/questions/import?dryRun=true", editor.AccessToken, bad); status != 200 || len(rep.Errors) != 2 {
		t.Fatalf("dry run of bad file: %d %+v", status, rep)
	}

	// A file that isn't valid CSV at all is reported as a whole-file problem.
	if status, rep = e.postCSV("/v1/admin/questions/import", editor.AccessToken, "nothing useful\n"); status != 422 || len(rep.Errors) != 1 || rep.Errors[0].Row != 0 {
		t.Fatalf("junk file: %d %+v", status, rep)
	}

	// The clean file creates three drafts with their own ids, in file order, each with a revision.
	status, rep = e.postCSV("/v1/admin/questions/import", editor.AccessToken, good)
	if status != 200 || rep.Created != 3 || len(rep.Errors) != 0 {
		t.Fatalf("import: %d %+v", status, rep)
	}
	if count() != before+3 {
		t.Fatalf("count %d, want %d", count(), before+3)
	}
	var list struct {
		Questions []struct {
			ID, Status, Category string
			Daily                bool
			Text                 question.Localized
		} `json:"questions"`
	}
	e.must(200, "GET", "/v1/admin/questions?status=draft", editor.AccessToken, nil, &list)
	if len(list.Questions) != 3 {
		t.Fatalf("drafts: %+v", list.Questions)
	}
	if list.Questions[0].ID != "bks-101" || list.Questions[1].ID != "bks-102" || list.Questions[0].Text.En != "Import one" || !list.Questions[0].Daily {
		t.Fatalf("drafts: %+v", list.Questions)
	}
	var detail struct {
		Revisions []struct{ Action, Note string } `json:"revisions"`
	}
	e.must(200, "GET", "/v1/admin/questions/bks-101", editor.AccessToken, nil, &detail)
	if len(detail.Revisions) != 1 || detail.Revisions[0].Action != "created" || detail.Revisions[0].Note != "csv import" {
		t.Fatalf("revisions: %+v", detail.Revisions)
	}

	// Uploading the same file again is refused: every question is already in the bank.
	if status, rep = e.postCSV("/v1/admin/questions/import", editor.AccessToken, good); status != 422 || len(rep.Errors) != 3 {
		t.Fatalf("re-import: %d %+v", status, rep)
	}
}
