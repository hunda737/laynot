package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

const (
	bcPath   = "/v1/admin/broadcasts"
	nextPath = "/v1/internal/broadcasts/next"
)

type bcItem struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Status   string `json:"status"`
	HasImage bool   `json:"hasImage"`
	Total    int    `json:"total"`
	Sent     int    `json:"sent"`
}

type bcJob struct {
	Job *struct {
		ID             int64            `json:"id"`
		Title          string           `json:"title"`
		HasImage       bool             `json:"hasImage"`
		Buttons        []map[string]any `json:"buttons"`
		TestTelegramID *int64           `json:"testTelegramId"`
	} `json:"job"`
}

func (e *env) nextJob() bcJob {
	e.t.Helper()
	var out bcJob
	e.must(200, "POST", nextPath, botAPISecret, map[string]any{"audience": map[string]int{"all": 7, "en": 4, "am": 3}}, &out)
	return out
}

func (e *env) raw(method, path, token string, body []byte) (int, []byte, string) {
	e.t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b, res.Header.Get("Content-Type")
}

func message(over map[string]any) map[string]any {
	m := map[string]any{"title": "News", "body": "Hello", "audience": "all"}
	for k, v := range over {
		m[k] = v
	}
	return m
}

func TestBroadcastFromPortalToBot(t *testing.T) {
	e := newEnv(t)
	tok := e.admin(3001).tok()
	var bad apiErr
	e.must(503, "POST", bcPath, tok, message(nil), &bad) // the bot has never asked for work
	if bad.Error.Code != "bot_offline" {
		t.Fatalf("code %q", bad.Error.Code)
	}
	if j := e.nextJob(); j.Job != nil {
		t.Fatalf("job %+v", j.Job)
	}

	var pic bytes.Buffer
	if err := png.Encode(&pic, image.NewRGBA(image.Rect(0, 0, 40, 30))); err != nil {
		t.Fatal(err)
	}
	status, raw, _ := e.raw("POST", "/v1/admin/broadcast-images", tok, pic.Bytes())
	var img struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(raw, &img); status != 201 || err != nil {
		t.Fatalf("upload %d %s", status, raw)
	}

	var made, test bcItem
	e.must(201, "POST", bcPath, tok, message(map[string]any{"imageId": img.ID, "buttons": []map[string]any{
		{"text": "Play", "kind": "play"}, {"text": "Site", "kind": "link", "url": "https://x.example/a"}}}), &made)
	e.must(201, "POST", bcPath, tok, message(map[string]any{"test": true}), &test)

	j := e.nextJob() // a test goes ahead of a long broadcast
	if j.Job == nil || j.Job.ID != test.ID || j.Job.TestTelegramID == nil || *j.Job.TestTelegramID != 3001 {
		t.Fatalf("first job %+v", j.Job)
	}
	progress := func(id int64, body map[string]any) (cancelled bool) {
		t.Helper()
		var out map[string]bool
		e.must(200, "POST", "/v1/internal/broadcasts/"+itoa(id)+"/progress", botAPISecret, body, &out)
		return out["cancelled"]
	}
	progress(test.ID, map[string]any{"total": 1, "sent": 1, "done": true})

	j = e.nextJob()
	if j.Job == nil || j.Job.ID != made.ID || !j.Job.HasImage || len(j.Job.Buttons) != 2 || j.Job.TestTelegramID != nil {
		t.Fatalf("second job %+v", j.Job)
	}
	if again := e.nextJob(); again.Job == nil || again.Job.ID != made.ID {
		t.Fatal("an unfinished broadcast must come back after a bot restart")
	}
	status, raw, kind := e.raw("GET", "/v1/internal/broadcasts/"+itoa(made.ID)+"/image", botAPISecret, nil)
	if status != 200 || kind != "image/png" || !bytes.Equal(raw, pic.Bytes()) {
		t.Fatalf("image %d %s, %d bytes", status, kind, len(raw))
	}
	if progress(made.ID, map[string]any{"total": 7, "sent": 3}) {
		t.Fatal("not cancelled yet")
	}

	var list struct {
		Broadcasts []bcItem `json:"broadcasts"`
		Bot        struct {
			Online   bool           `json:"online"`
			Audience map[string]int `json:"audience"`
		} `json:"bot"`
	}
	e.must(200, "GET", bcPath, tok, nil, &list)
	if len(list.Broadcasts) != 1 || list.Broadcasts[0].Status != "sending" || list.Broadcasts[0].Sent != 3 || !list.Bot.Online || list.Bot.Audience["am"] != 3 {
		t.Fatalf("list %+v", list)
	}

	e.must(200, "POST", bcPath+"/"+itoa(made.ID)+"/cancel", tok, nil, nil)
	if !progress(made.ID, map[string]any{"total": 7, "sent": 4, "done": true}) {
		t.Fatal("the bot must hear that it was cancelled")
	}
	e.must(409, "POST", bcPath+"/"+itoa(made.ID)+"/cancel", tok, nil, nil)
	e.must(200, "GET", bcPath, tok, nil, &list)
	if list.Broadcasts[0].Status != "cancelled" || list.Broadcasts[0].Sent != 4 {
		t.Fatalf("after cancel %+v", list.Broadcasts[0])
	}
	if j := e.nextJob(); j.Job != nil {
		t.Fatalf("job left %+v", j.Job)
	}

	e.advance(2 * time.Minute)
	e.must(200, "GET", bcPath, e.admin(3001).tok(), nil, &list)
	if list.Bot.Online {
		t.Fatal("a silent bot must show as offline")
	}
}

func TestBroadcastRefusals(t *testing.T) {
	e := newEnv(t)
	tok := e.admin(3002).tok()
	e.nextJob()
	link := func(u string) map[string]any {
		return map[string]any{"buttons": []map[string]any{{"text": "Go", "kind": "link", "url": u}}}
	}
	five := make([]map[string]any, 5)
	for i := range five {
		five[i] = map[string]any{"text": "a", "kind": "play"}
	}
	for name, over := range map[string]map[string]any{
		"empty":        {"title": " ", "body": ""},
		"long title":   {"title": strings.Repeat("a", 121)},
		"long text":    {"body": strings.Repeat("a", 4001)},
		"long caption": {"body": strings.Repeat("a", 1001), "imageId": 1},
		"audience":     {"audience": "x"},
		"no image":     {"imageId": 999},
		"http":         link("http://x.example"),
		"javascript":   link("javascript:alert(1)"),
		"no host":      link("https://"),
		"five buttons": {"buttons": five},
		"button text":  {"buttons": []map[string]any{{"text": " ", "kind": "play"}}},
		"button kind":  {"buttons": []map[string]any{{"text": "a", "kind": "x"}}},
	} {
		if code := e.call("POST", bcPath, tok, message(over), nil); code != 400 {
			t.Errorf("%s: status %d", name, code)
		}
	}
	for name, data := range map[string][]byte{"text": []byte("hello"), "broken": []byte("\x89PNG\r\n\x1a\nxxxx"), "svg": []byte("<svg/>")} {
		if code, _, _ := e.raw("POST", "/v1/admin/broadcast-images", tok, data); code != 400 {
			t.Errorf("image %s: status %d", name, code)
		}
	}
	if code, _, _ := e.raw("POST", "/v1/admin/broadcast-images", tok, make([]byte, 5<<20+1)); code != 413 {
		t.Errorf("large image: status %d", code)
	}

	// Editors and players can't write to everyone, and nobody but the bot can act as the bot.
	ed := e.telegramLogin(3003, "E")
	e.promote(ed.User.ID, "editor")
	player := e.telegramLogin(3004, "P").AccessToken
	for _, other := range []string{ed.AccessToken, player} {
		e.must(403, "GET", bcPath, other, nil, nil)
		e.must(403, "POST", bcPath, other, message(nil), nil)
		e.must(403, "POST", "/v1/admin/broadcast-images", other, nil, nil)
	}
	for _, other := range []string{"", tok, "wrong"} {
		e.must(401, "POST", nextPath, other, map[string]any{}, nil)
		e.must(401, "GET", "/v1/internal/broadcasts/1/image", other, nil, nil)
		e.must(401, "POST", "/v1/internal/broadcasts/1/progress", other, map[string]any{}, nil)
	}
}
