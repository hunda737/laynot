package server

import (
	"context"
	"testing"
)

type sectionsBody struct {
	Sections map[string]bool `json:"sections"`
}

func TestAdminChoosesWhichSectionsPlayersSee(t *testing.T) {
	e := newEnv(t)
	st := e.liveStaff()
	on := func(m map[string]bool) sectionsBody { return sectionsBody{m} }
	get := func() map[string]bool {
		var out sectionsBody
		e.must(200, "GET", "/v1/sections", "", nil, &out) // nobody is signed in yet
		return out.Sections
	}

	all := get()
	if len(all) != 8 {
		t.Fatalf("sections = %v", all)
	}
	for id, shown := range all {
		if !shown {
			t.Errorf("%s starts hidden", id)
		}
	}

	e.must(403, "PUT", "/v1/admin/sections", st.editor.AccessToken, on(map[string]bool{"games": false}), nil)
	e.must(403, "PUT", "/v1/admin/sections", st.player.AccessToken, on(map[string]bool{"games": false}), nil)
	e.must(401, "PUT", "/v1/admin/sections", "", on(map[string]bool{"games": false}), nil)

	// A change names only what it changes.
	e.must(200, "PUT", "/v1/admin/sections", st.admin.AccessToken, on(map[string]bool{"games": false, "ads": false}), nil)
	e.must(200, "PUT", "/v1/admin/sections", st.admin.AccessToken, on(map[string]bool{"ads": true}), nil)
	for id, shown := range get() {
		if shown != (id != "games") {
			t.Errorf("%s shown = %v", id, shown)
		}
	}

	// Refused, and nothing changes: a section we don't have, and leaving players nothing to play.
	e.must(400, "PUT", "/v1/admin/sections", st.admin.AccessToken, on(map[string]bool{"street": false, "nope": false}), nil)
	e.must(400, "PUT", "/v1/admin/sections", st.admin.AccessToken,
		on(map[string]bool{"daily": false, "categories": false, "duels": false, "live": false, "street": false}), nil)
	if v := get(); !v["street"] || !v["daily"] {
		t.Errorf("a refused change was saved: %v", v)
	}

	// A value nobody can read hides nothing.
	if _, err := e.pool.Exec(context.Background(), `UPDATE settings SET value = '"x"' WHERE key = 'app_hidden_sections'`); err != nil {
		t.Fatal(err)
	}
	if !get()["games"] {
		t.Error("a bad value hid a section")
	}
}
