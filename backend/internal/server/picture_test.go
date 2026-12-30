package server

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"laynot/backend/internal/picture"
	"laynot/backend/internal/testutil"
)

// current marks a request as coming from an app that can show pictures.
const current = "?pictures=1"

func flagKey(t *testing.T, code string) string {
	t.Helper()
	key := picture.Resolve(code)
	if !picture.ValidKey(key) {
		t.Fatalf("no flag for %q", code)
	}
	return key
}

func (e *env) fetch(method, path, token string, body []byte, contentType string) (*http.Response, []byte) {
	e.t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, bytes.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, b
}

// The app and the API carry their own copy of each flag. They must be the same files.
func TestBuiltInFlagsMatchTheApps(t *testing.T) {
	dir := filepath.Join(testutil.ModuleRoot(t), "..", "app", "assets", "flags")
	for _, f := range picture.Flags() {
		app, err := os.ReadFile(filepath.Join(dir, f.Key+".png"))
		if err != nil {
			t.Fatalf("%s: %v", f.Code, err)
		}
		_, api, err := picture.Get(context.Background(), nil, f.Key)
		if err != nil || !bytes.Equal(app, api) || picture.KeyOf(api) != f.Key {
			t.Errorf("%s: the copies differ or the key isn't made from the bytes (%v)", f.Code, err)
		}
	}
	// Every flag question in the seed points at a flag we have.
	for id, q := range bank(t) {
		if q.Category == "flags" && q.Picture == "" {
			t.Errorf("%s has no picture", id)
		}
		if q.Picture != "" {
			if _, _, err := picture.Get(context.Background(), nil, q.Picture); err != nil {
				t.Errorf("%s: %v", id, err)
			}
		}
	}
}

func TestPictureUploadAndServing(t *testing.T) {
	e := newEnv(t)
	ed := e.editor(t, 7001)
	player := e.telegramLogin(7002, "player")

	res, body := e.fetch("GET", "/v1/pictures/"+flagKey(t, "et"), "", nil, "")
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/png" || len(body) == 0 ||
		res.Header.Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("flag: %d %v", res.StatusCode, res.Header)
	}
	for _, key := range []string{"0123456789abcdef0123456789abcdef", "et", "..%2Fflags.json"} {
		if res, _ := e.fetch("GET", "/v1/pictures/"+key, "", nil, ""); res.StatusCode != 404 {
			t.Errorf("%s: status %d", key, res.StatusCode)
		}
	}

	var file bytes.Buffer
	if err := png.Encode(&file, image.NewGray(image.Rect(0, 0, 200, 150))); err != nil {
		t.Fatal(err)
	}
	var tiny bytes.Buffer
	_ = png.Encode(&tiny, image.NewGray(image.Rect(0, 0, 10, 10)))

	if res, _ := e.fetch("POST", "/v1/admin/pictures", player.AccessToken, file.Bytes(), "image/png"); res.StatusCode != 403 {
		t.Fatalf("a player uploaded: %d", res.StatusCode)
	}
	for name, bad := range map[string][]byte{"text": []byte("hello"), "tiny": tiny.Bytes(), "cut off": file.Bytes()[:60],
		"svg": []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`)} {
		if res, _ := e.fetch("POST", "/v1/admin/pictures", ed, bad, "image/png"); res.StatusCode != 400 {
			t.Errorf("%s: status %d", name, res.StatusCode)
		}
	}
	if res, _ := e.fetch("POST", "/v1/admin/pictures", ed, make([]byte, picture.MaxBytes+1), "image/png"); res.StatusCode != 413 &&
		res.StatusCode != 400 {
		t.Errorf("too big: status %d", res.StatusCode)
	}

	for range 2 { // the same picture twice is kept once
		var up struct{ Key string }
		res, body := e.fetch("POST", "/v1/admin/pictures", ed, file.Bytes(), "image/png")
		if res.StatusCode != 201 {
			t.Fatalf("upload: %d %s", res.StatusCode, body)
		}
		up.Key = picture.KeyOf(file.Bytes())
		res, got := e.fetch("GET", "/v1/pictures/"+up.Key, "", nil, "")
		if res.StatusCode != 200 || !bytes.Equal(got, file.Bytes()) {
			t.Fatalf("download: %d", res.StatusCode)
		}
	}

	var flags struct {
		Flags []picture.Flag `json:"flags"`
	}
	e.must(200, "GET", "/v1/admin/pictures/flags", ed, nil, &flags)
	if len(flags.Flags) != 195 {
		t.Fatalf("flags: %d", len(flags.Flags))
	}
}

func TestQuestionPictureRules(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 7101)

	loc := func(s string) map[string]string { return map[string]string{"en": s, "am": s + " am"} }
	body := func(pic string) map[string]any {
		return map[string]any{"category": "flags", "difficulty": "easy", "text": loc("Whose flag is this one?"), "fact": loc("f"),
			"choices": []any{loc("a"), loc("b"), loc("c"), loc("d")}, "picture": pic}
	}
	e.must(400, "POST", "/v1/admin/questions", ed, body(""), nil)
	e.must(400, "POST", "/v1/admin/questions", ed, body("0123456789abcdef0123456789abcdef"), nil)
	e.must(400, "POST", "/v1/admin/questions", ed, body("xx"), nil)
	var q struct {
		ID      string
		Picture string
		Version int
	}
	e.must(201, "POST", "/v1/admin/questions", ed, body("et"), &q)
	if q.Picture != flagKey(t, "et") {
		t.Fatalf("picture %q", q.Picture)
	}
	e.must(400, "PATCH", "/v1/admin/questions/"+q.ID, ed, map[string]any{"picture": ""}, nil)
	e.must(200, "PATCH", "/v1/admin/questions/"+q.ID, ed, map[string]any{"picture": flagKey(t, "ke")}, &q)
	if q.Picture != flagKey(t, "ke") {
		t.Fatalf("after a change: %q", q.Picture)
	}

	// A CSV: the same words about two flags are two questions; the same words about the same flag are one.
	header := "category,difficulty,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am,picture\n"
	row := func(pic string) string {
		return "flags,easy,Name this flag,ይህን,a,a,b,b,c,c,d,d,f,f," + pic + "\n"
	}
	upload := func(csv string) (rep struct {
		Created int
		Errors  []struct{ Message string }
	}) {
		res, out := e.fetch("POST", "/v1/admin/questions/import", ed, []byte(csv), "text/csv")
		if res.StatusCode != 200 && res.StatusCode != 201 && res.StatusCode != 422 {
			t.Fatalf("import: %d %s", res.StatusCode, out)
		}
		if err := json.Unmarshal(out, &rep); err != nil {
			t.Fatal(err)
		}
		return rep
	}
	if rep := upload(header + row("et") + row("flag:ke")); rep.Created != 2 {
		t.Fatalf("%+v", rep)
	}
	if rep := upload(header + row("et")); rep.Created != 0 || len(rep.Errors) != 1 {
		t.Fatalf("a repeat: %+v", rep)
	}
	if rep := upload(header + row("zz") + row("")); rep.Created != 0 || len(rep.Errors) != 2 {
		t.Fatalf("bad pictures: %+v", rep)
	}
}

// An app that doesn't say it can show pictures is an older copy still open on a phone.
func TestAnOlderAppNeverGetsAPictureQuestion(t *testing.T) {
	e := newEnv(t)
	e.seed()
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	a.addFriend(201, b.code())
	e.promote(a.User.ID, "admin")
	e.promote(b.User.ID, "admin")

	type named struct{ ID string }
	var cats struct{ Categories []named }
	var topics struct{ Topics []named }
	for query, want := range map[string]int{"": 8, current: 10} {
		e.must(200, "GET", "/v1/categories"+query, a.tok(), nil, &cats)
		e.must(200, "GET", "/v1/topics"+query, a.tok(), nil, &topics)
		if len(cats.Categories) != want || len(topics.Topics) != want {
			t.Fatalf("%q: %d categories, %d topics, want %d", query, len(cats.Categories), len(topics.Topics), want)
		}
	}

	var practice struct {
		Questions []struct{ Category, Picture string }
	}
	for range 3 {
		e.must(200, "GET", "/v1/practice?n=20", a.tok(), nil, &practice)
		for _, q := range practice.Questions {
			if q.Picture != "" || q.Category == "flags" || q.Category == "capitals" {
				t.Fatalf("old practice served %+v", q)
			}
		}
	}

	// Topic Play: a round a current app started can't be resumed on an old one.
	var round struct {
		Items []struct{ Picture string }
	}
	e.must(200, "POST", "/v1/topics/flags/rounds"+current, a.tok(), map[string]any{}, &round)
	if len(round.Items) == 0 || round.Items[0].Picture == "" {
		t.Fatalf("flags round: %+v", round)
	}
	var fail apiErr
	e.must(410, "POST", "/v1/topics/flags/rounds", a.tok(), map[string]any{}, &fail)
	if fail.Error.Code != "update_required" {
		t.Fatalf("code %q", fail.Error.Code)
	}

	// Duels.
	create := func(query, category string, want int) (d struct {
		ID, Category string
		Questions    []string
		Share        *struct{ Code string }
	}) {
		body := map[string]any{"category": category, "opponent": map[string]any{"friendId": b.code()}}
		if category == "open-flags" {
			body = map[string]any{"category": "flags", "opponent": map[string]any{"open": true}}
		}
		e.must(want, "POST", "/v1/duels"+query, a.tok(), body, &d)
		return d
	}
	create("", "flags", 409)
	create(current, "flags", 201)
	open := create(current, "open-flags", 201)
	var list struct{ Duels []named }
	e.must(200, "GET", "/v1/duels", b.tok(), nil, &list)
	if len(list.Duels) != 0 {
		t.Fatalf("old list shows %d flag duels", len(list.Duels))
	}
	e.must(200, "GET", "/v1/duels"+current, b.tok(), nil, &list)
	if len(list.Duels) != 1 {
		t.Fatalf("current list: %d", len(list.Duels))
	}
	stranger := e.refUser(3, "Sara")
	e.must(410, "POST", "/v1/duels/join", stranger.tok(), map[string]any{"invite": open.Share.Code}, nil)
	e.must(200, "POST", "/v1/duels/join"+current, stranger.tok(), map[string]any{"invite": open.Share.Code}, nil)

	// Live rooms.
	var room struct{ Code string }
	e.must(201, "POST", "/v1/rooms"+current, a.tok(), map[string]any{"category": "flags"}, &room)
	e.must(410, "GET", "/v1/rooms/"+room.Code, b.tok(), nil, nil)
	e.must(200, "GET", "/v1/rooms/"+room.Code+current, b.tok(), nil, nil)
	// An old app asking for flags gets a room of other questions, which a current app and an old one can both join.
	var own struct{ Code string }
	e.must(201, "POST", "/v1/rooms", b.tok(), map[string]any{"category": "flags"}, &own)
	e.must(200, "GET", "/v1/rooms/"+own.Code, a.tok(), nil, nil)
}

func TestDailyWithAPictureQuestion(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 7201)
	p := e.telegramLogin(7202, "player")
	today := "2026-11-26"
	e.must(200, "POST", "/v1/admin/daily/"+today+"/autofill", ed, nil, nil)
	e.must(200, "POST", "/v1/admin/daily/"+today+"/approve", ed, nil, nil)

	// Make the whole set capitals with a picture on the last one, so the first question shows the relabelling.
	ids := e.column(`SELECT i ->> 'questionId' FROM daily_sets, jsonb_array_elements(items) WITH ORDINALITY AS x (i, n)
		WHERE day = '2026-11-26' ORDER BY n`)
	exec := func(sql string, args ...any) {
		if _, err := e.pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE questions SET category_id = 'capitals' WHERE id = ANY($1)`, ids)
	exec(`UPDATE questions SET picture = $2 WHERE id = $1`, ids[len(ids)-1], flagKey(t, "et"))

	var fail apiErr
	e.must(410, "POST", "/v1/daily/next", p.AccessToken, nil, &fail)
	if fail.Error.Code != "update_required" {
		t.Fatalf("code %q", fail.Error.Code)
	}
	if n := e.column(`SELECT id::text FROM daily_attempts`); len(n) != 0 {
		t.Fatal("a refused player was counted as having started")
	}

	// Without the picture an old app plays, and is told a category it knows.
	exec(`UPDATE questions SET picture = '' WHERE id = ANY($1)`, ids)
	var next struct{ Question struct{ Category string } }
	e.must(200, "POST", "/v1/daily/next", p.AccessToken, nil, &next)
	if next.Question.Category != "geography" {
		t.Fatalf("old app told %q", next.Question.Category)
	}
	e.must(200, "POST", "/v1/daily/next"+current, p.AccessToken, nil, &next)
	if next.Question.Category != "capitals" {
		t.Fatalf("current app told %q", next.Question.Category)
	}
}
