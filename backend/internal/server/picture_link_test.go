package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"laynot/backend/internal/picture"
)

func TestPicturesFromLinks(t *testing.T) {
	e := newEnv(t)
	e.seed()
	ed := e.editor(t, 7201)
	player := e.telegramLogin(7202, "player")

	draw := func(w int) []byte {
		var b bytes.Buffer
		if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, w, 150))); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	var asked, busy atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		switch r.URL.Path {
		case "/Messi.PNG": // the case of an address matters
			_, _ = w.Write(draw(200))
		case "/moved":
			http.Redirect(w, r, "/Messi.PNG", http.StatusFound)
		case "/busy": // works the second time
			if busy.Add(1) == 1 {
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			_, _ = w.Write(draw(210))
		case "/big":
			_, _ = w.Write(append(draw(200), make([]byte, picture.MaxBytes)...))
		case "/text":
			_, _ = w.Write([]byte("hello"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer site.Close()

	link := func(u string) map[string]any { return map[string]any{"url": u} }
	e.must(403, "POST", "/v1/admin/pictures/link", player.AccessToken, link(site.URL+"/Messi.PNG"), nil)
	e.must(400, "POST", "/v1/admin/pictures/link", ed, link(site.URL+"/Messi.PNG"), nil) // inside our own network
	if asked.Load() != 0 {
		t.Fatal("the link was opened")
	}
	e.deps.Questions.Links.AllowLocal = true

	var up struct{ Key string }
	for _, p := range []string{"/Messi.PNG", "/moved"} {
		e.must(201, "POST", "/v1/admin/pictures/link", ed, link(site.URL+p), &up)
		if res, got := e.fetch("GET", "/v1/pictures/"+up.Key, "", nil, ""); res.StatusCode != 200 || !bytes.Equal(got, draw(200)) {
			t.Fatalf("%s: %d", p, res.StatusCode)
		}
	}
	e.must(413, "POST", "/v1/admin/pictures/link", ed, link(site.URL+"/big"), nil)
	e.must(400, "POST", "/v1/admin/pictures/link", ed, link(site.URL+"/text"), nil)
	e.must(400, "POST", "/v1/admin/pictures/link", ed, link(site.URL+"/none"), nil)

	// A CSV.
	type report struct {
		Rows, Created int
		Errors        []struct {
			Row     int
			Message string
		}
	}
	send := func(dry string, rows ...string) (rep report) {
		t.Helper()
		csv := "category,difficulty,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am,picture\n"
		for _, r := range rows {
			cat, pic, _ := strings.Cut(r, " ")
			csv += cat + ",easy,Who is this,ማን ነው,a,a,b,b,c,c,d,d,f,f," + pic + "\n"
		}
		res, out := e.fetch("POST", "/v1/admin/questions/import"+dry, ed, []byte(csv), "text/csv")
		if res.StatusCode != 200 && res.StatusCode != 422 {
			t.Fatalf("import: %d %s", res.StatusCode, out)
		}
		if err := json.Unmarshal(out, &rep); err != nil {
			t.Fatal(err)
		}
		return rep
	}

	rep := send("?dryRun=true", "football "+site.URL+"/Messi.PNG", "football "+site.URL+"/none", "flags "+site.URL+"/busy", "football "+site.URL+"/moved")
	if rep.Rows != 4 || len(rep.Errors) != 2 || rep.Errors[0].Row != 3 || !strings.Contains(rep.Errors[0].Message, "404") ||
		rep.Errors[1].Row != 5 || !strings.Contains(rep.Errors[1].Message, "same text_en as row 2") { // the same picture at another address
		t.Fatalf("%+v", rep)
	}
	before := asked.Load()
	rep = send("", "football "+site.URL+"/Messi.PNG", "flags "+site.URL+"/busy", "football ")
	if rep.Created != 3 || len(rep.Errors) != 0 {
		t.Fatalf("%+v", rep)
	}
	if asked.Load() != before {
		t.Fatal("the pictures were downloaded again")
	}
	keys := e.column(`SELECT picture FROM questions WHERE text->>'en' = 'Who is this' ORDER BY ord`)
	if len(keys) != 3 || keys[0] != picture.KeyOf(draw(200)) || keys[1] != picture.KeyOf(draw(210)) || keys[2] != "" {
		t.Fatalf("%q", keys)
	}
}
