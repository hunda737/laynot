package server

import "testing"

func TestQuestionBulk(t *testing.T) {
	e := newEnv(t)
	e.seed()
	admin := e.phoneLogin("0944100001")
	editor := e.phoneLogin("0944100002")
	player := e.phoneLogin("0944100003")
	e.promote(admin.User.ID, "admin")
	e.promote(editor.User.ID, "editor")

	const path = "/v1/admin/questions/bulk"
	create := func() string {
		var q qBody
		e.must(201, "POST", "/v1/admin/questions", editor.AccessToken, newQuestion(), &q)
		return q.ID
	}
	type result struct {
		Done   []string                    `json:"done"`
		Failed []struct{ ID, Code string } `json:"failed"`
	}
	bulk := func(token, action, note string, ids ...string) result {
		t.Helper()
		var r result
		e.must(200, "POST", path, token, map[string]any{"ids": ids, "action": action, "note": note}, &r)
		return r
	}
	expect := func(r result, done int, failed ...string) {
		t.Helper()
		if len(r.Done) != done || len(r.Failed) != len(failed) {
			t.Fatalf("got %+v, want %d done and %v failed", r, done, failed)
		}
		for i, code := range failed {
			if r.Failed[i].Code != code {
				t.Fatalf("failure %d = %+v, want %s", i, r.Failed[i], code)
			}
		}
	}
	status := func(id, want string) {
		t.Helper()
		var d struct {
			Status string `json:"status"`
		}
		if err := e.pool.QueryRow(t.Context(), `SELECT status FROM questions WHERE id = $1`, id).Scan(&d.Status); err != nil || d.Status != want {
			t.Fatalf("%s is %q (%v), want %s", id, d.Status, err, want)
		}
	}

	a, b := create(), create()
	e.must(403, "POST", path, player.AccessToken, map[string]any{"ids": []string{a}, "action": "publish"}, nil)
	e.must(400, "POST", path, admin.AccessToken, map[string]any{"ids": []string{}, "action": "publish"}, nil)
	e.must(400, "POST", path, admin.AccessToken, map[string]any{"ids": make([]string, 501), "action": "publish"}, nil)
	e.must(400, "POST", path, admin.AccessToken, map[string]any{"ids": []string{a}, "action": "delete"}, nil)
	e.must(400, "POST", path, admin.AccessToken, map[string]any{"ids": []string{a}, "action": "reject"}, nil)

	// An editor can't skip the review, on a draft or on their own question.
	expect(bulk(editor.AccessToken, "publish", "", a), 0, "forbidden")
	status(a, "draft")
	expect(bulk(editor.AccessToken, "submit", "", a), 1)
	expect(bulk(editor.AccessToken, "publish", "", a), 0, "forbidden")
	status(a, "in_review")

	// An admin publishes a reviewed question and a draft together. Repeats count once, and one that doesn't
	// exist doesn't stop the others.
	expect(bulk(admin.AccessToken, "publish", "", a, "nope-1", b, b), 2, "not_found")
	status(a, "published")
	status(b, "published")
	var detail struct {
		Revisions []struct{ Action string } `json:"revisions"`
	}
	e.must(200, "GET", "/v1/admin/questions/"+b, admin.AccessToken, nil, &detail)
	if len(detail.Revisions) != 3 || detail.Revisions[0].Action != "approved" || detail.Revisions[1].Action != "submitted" {
		t.Fatalf("history of a published draft: %+v", detail.Revisions)
	}

	expect(bulk(admin.AccessToken, "publish", "", a), 0, "bad_status")
	expect(bulk(editor.AccessToken, "retire", "", a, b), 2)
	status(b, "retired")
	expect(bulk(editor.AccessToken, "reopen", "", a, b), 2)
	expect(bulk(editor.AccessToken, "submit", "", a, b), 2)
	expect(bulk(admin.AccessToken, "reject", "Wrong year", a, b), 2)
	status(a, "draft")
}
