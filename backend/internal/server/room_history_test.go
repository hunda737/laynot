package server

import (
	"context"
	"testing"
	"time"
)

type rHistoryGame struct {
	ID        string  `json:"id"`
	Code      string  `json:"code"`
	HostID    int64   `json:"hostId"`
	HostName  *string `json:"hostName"`
	Ended     string  `json:"ended"`
	Players   int     `json:"players"`
	Questions int     `json:"questions"`
}

type rHistoryList struct {
	Games []rHistoryGame `json:"games"`
	Total int            `json:"total"`
	Page  int            `json:"page"`
}

type rHistoryDetail struct {
	Game    rHistoryGame `json:"game"`
	Players []struct {
		UserID  int64 `json:"userId"`
		Rank    *int  `json:"rank"`
		Score   int   `json:"score"`
		Correct int   `json:"correct"`
		Coins   int   `json:"coins"`
	} `json:"players"`
	Questions []struct {
		Index      int               `json:"index"`
		QuestionID string            `json:"questionId"`
		Text       map[string]string `json:"text"`
		Right      int               `json:"right"`
		Wrong      int               `json:"wrong"`
		NoAnswer   int               `json:"noAnswer"`
	} `json:"questions"`
}

func TestRoomHistory(t *testing.T) {
	e := newEnv(t)
	e.openRooms()
	e.seed()
	host := e.refUser(7601, "Hana")
	guest := e.refUser(7602, "Mulu")
	editor := e.telegramLogin(7603, "Editor")
	e.promote(editor.User.ID, "editor")

	e.must(401, "GET", "/v1/admin/room-history", "", nil, nil)
	e.must(403, "GET", "/v1/admin/room-history", host.tok(), nil, nil)
	e.must(403, "GET", "/v1/admin/room-history/x", host.tok(), nil, nil)
	var list rHistoryList
	e.must(200, "GET", "/v1/admin/room-history", editor.AccessToken, nil, &list)
	if list.Total != 0 || list.Games == nil || len(list.Games) != 0 {
		t.Fatalf("empty: %+v", list)
	}

	info := e.createRoom(host.tok())
	hs := e.joinRoom(info.Code, host.tok())
	hs.state("the lobby", phaseIs("lobby", -1))
	gs := e.joinRoom(info.Code, guest.tok())
	hs.state("two players", func(m map[string]any) bool { return len(m["players"].([]any)) == 2 })
	hs.send(map[string]any{"type": "start"})
	for q := 0; q < 7; q++ {
		hs.state("a question", phaseIs("question", q))
		gs.state("the guest's question", phaseIs("question", q))
		if q == 0 { // only the guest answers, once
			gs.send(map[string]any{"type": "answer", "index": q, "pick": 0, "clientMs": 500})
			gs.state("the answer taken", func(m map[string]any) bool { return len(m["yours"].([]any)) == 1 && m["yours"].([]any)[0] != nil })
		}
		e.advance(17 * time.Second) // exactly the phase's length with someone missing, so the clock stays in step with the game's
		e.tickRooms()
		hs.state("the reveal", phaseIs("reveal", q))
		e.advance(3 * time.Second)
		e.tickRooms()
	}
	hs.state("the final", phaseIs("final", 6))
	e.deps.Rooms.SaveHistory(context.Background())

	e.must(200, "GET", "/v1/admin/room-history", editor.AccessToken, nil, &list)
	if list.Total != 1 || list.Page != 1 || len(list.Games) != 1 {
		t.Fatalf("list: %+v", list)
	}
	g := list.Games[0]
	if g.Code != info.Code || g.HostID != host.User.ID || g.HostName == nil || *g.HostName != "Hana" || g.Ended != "finished" || g.Players != 2 || g.Questions != 7 {
		t.Fatalf("game: %+v", g)
	}

	var d rHistoryDetail
	e.must(200, "GET", "/v1/admin/room-history/"+g.ID, editor.AccessToken, nil, &d)
	// The guest joined second and leads.
	if len(d.Players) != 2 || d.Players[0].UserID != guest.User.ID || *d.Players[0].Rank != 1 || d.Players[0].Correct != 1 ||
		d.Players[0].Score <= d.Players[1].Score || d.Players[0].Coins != 30 {
		t.Fatalf("players: %+v", d.Players)
	}
	if len(d.Questions) != 7 || d.Questions[0].Right != 1 || d.Questions[0].NoAnswer != 1 || d.Questions[1].NoAnswer != 2 ||
		d.Questions[0].Text["en"] == "" || d.Questions[0].QuestionID == "" {
		t.Fatalf("questions: %+v", d.Questions)
	}
	var eb apiErr
	e.must(404, "GET", "/v1/admin/room-history/nope", editor.AccessToken, nil, &eb)
	if eb.Error.Code != "game_not_found" {
		t.Fatalf("%+v", eb)
	}

	// Fifty to a page, the latest started first.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO room_games (game_id, code, host_id, max_players, question_count,
			created_at, started_at, ended_at, ended, player_count)
		SELECT 'old-' || n, '1000', $1, 20, 7, '2026-01-01'::timestamptz, '2026-01-01'::timestamptz + n * interval '1 minute',
			'2026-01-02'::timestamptz, 'abandoned', 2
		FROM generate_series(1, 50) n`, host.User.ID); err != nil {
		t.Fatal(err)
	}
	e.must(200, "GET", "/v1/admin/room-history", editor.AccessToken, nil, &list)
	if list.Total != 51 || len(list.Games) != 50 || list.Games[0].ID != g.ID || list.Games[1].ID != "old-50" {
		t.Fatalf("page 1: %d of %d", len(list.Games), list.Total)
	}
	e.must(200, "GET", "/v1/admin/room-history?page=2", editor.AccessToken, nil, &list)
	if len(list.Games) != 1 || list.Games[0].ID != "old-1" || list.Page != 2 {
		t.Fatalf("page 2: %+v", list)
	}
	e.must(200, "GET", "/v1/admin/room-history?page=999999999", editor.AccessToken, nil, &list)
	if len(list.Games) != 0 {
		t.Fatalf("far page: %+v", list)
	}
}
