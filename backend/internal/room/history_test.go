package room

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"
)

// savedKit is a kit whose ended games can be read back.
type savedKit struct {
	*kit
	saved []GameRecord
	down  bool
}

func newSavedKit(t *testing.T) *savedKit {
	k := &savedKit{kit: newKit(t)}
	k.h.deps.Save = func(_ context.Context, g GameRecord) error {
		if k.down {
			return errors.New("db down")
		}
		k.saved = append(k.saved, g)
		return nil
	}
	return k
}

func (k *savedKit) one() GameRecord {
	k.t.Helper()
	k.h.SaveHistory(context.Background())
	if len(k.saved) != 1 {
		k.t.Fatalf("saved %d games", len(k.saved))
	}
	return k.saved[0]
}

// playOut lets the clock run a game to its end.
func (k *savedKit) playOut() {
	for range 2 * DefaultQuestions {
		k.advance((unansweredMs + RevealMs) * time.Millisecond)
	}
}

func TestAFinishedGameIsSavedOnce(t *testing.T) {
	k := newSavedKit(t)
	g := k.startGame(3)
	g.answer(1, 0, 1, 500) // wrong
	g.answer(2, 0, 0, 500) // right; player 3 says nothing
	k.playOut()

	r := k.one()
	if r.Game.Ended != EndFinished || r.Game.Code != g.code || r.Game.HostID != 1 || *r.Game.HostName != "User 1" ||
		r.Game.Players != 3 || r.Game.Questions != DefaultQuestions || !r.Game.EndedAt.After(r.Game.StartedAt) {
		t.Fatalf("game: %+v", r.Game)
	}
	if len(r.Players) != 3 || len(r.Questions) != DefaultQuestions {
		t.Fatalf("%d players, %d questions", len(r.Players), len(r.Questions))
	}
	winner := r.Players[1] // join order
	if winner.UserID != 2 || *winner.Rank != 1 || winner.Correct != 1 || winner.Score == 0 || winner.Coins != Coins(1, 1) || winner.Left {
		t.Fatalf("winner: %+v", winner)
	}
	if q := r.Questions[0]; q.QuestionID != "q1" || q.Right != 1 || q.Wrong != 1 || q.NoAnswer != 1 {
		t.Fatalf("question 1: %+v", q)
	}

	// Lingering, closing and shutting down add nothing.
	k.advance(FinalLinger)
	k.h.CloseAll()
	k.one()
}

func TestALobbyIsNotSaved(t *testing.T) {
	k := newSavedKit(t)
	k.create(1)
	k.advance(LobbyIdle)
	k.create(1)
	k.h.CloseAll()
	k.h.SaveHistory(context.Background())
	if len(k.saved) != 0 {
		t.Fatalf("%+v", k.saved)
	}
}

func TestAGameStaffCloseIsSavedWithoutCoins(t *testing.T) {
	k := newSavedKit(t)
	g := k.startGame(2)
	g.answer(2, 0, 0, 500)
	if !k.h.Close(g.snap(1).GameID) {
		t.Fatal("not closed")
	}
	r := k.one()
	if r.Game.Ended != EndClosed || len(r.Questions) != 1 || r.Players[1].Score == 0 || r.Players[1].Coins != 0 {
		t.Fatalf("%+v", r)
	}
}

func TestAGameEveryoneLeftIsSavedAsAbandoned(t *testing.T) {
	k := newSavedKit(t)
	g := k.startGame(2)
	for _, id := range []int64{2, 1} {
		k.send(g.code, id, g.conns[id], ClientMessage{Type: "leave"})
	}
	r := k.one()
	if r.Game.Ended != EndAbandoned || r.Game.Players != 2 {
		t.Fatalf("game: %+v", r.Game)
	}
	for _, p := range r.Players {
		if !p.Left || p.Rank != nil || p.Coins != 0 {
			t.Fatalf("player: %+v", p)
		}
	}
	if q := r.Questions[0]; q.NoAnswer != 0 {
		t.Fatalf("players who left aren't counted as not answering: %+v", q)
	}
}

func TestAPlayerWhoLeftKeepsTheirAnswersButNoRank(t *testing.T) {
	k := newSavedKit(t)
	g := k.startGame(3)
	g.answer(3, 0, 0, 500)
	k.send(g.code, 3, g.conns[3], ClientMessage{Type: "leave"})
	k.playOut()
	r := k.one()
	if p := r.Players[2]; !p.Left || p.Rank != nil || p.Score == 0 || p.Coins != 0 {
		t.Fatalf("%+v", p)
	}
	if r.Questions[0].Right != 1 || r.Questions[0].NoAnswer != 2 || r.Questions[1].NoAnswer != 2 {
		t.Fatalf("%+v", r.Questions[:2])
	}
}

func TestAFailingSaveIsRetriedAndTheGameCarriesOn(t *testing.T) {
	k := newSavedKit(t)
	k.down = true
	g := k.startGame(2)
	g.answer(2, 0, 0, 500)
	k.playOut()
	k.h.SaveHistory(context.Background())
	if k.h.Unsaved() != 1 || g.snap(2).Phase != PhaseFinal || len(k.paid) == 0 {
		t.Fatalf("unsaved %d, phase %s, paid %d", k.h.Unsaved(), g.snap(2).Phase, len(k.paid))
	}
	k.down = false
	k.one()
	if k.h.Unsaved() != 0 {
		t.Fatal("still waiting")
	}
}

func TestOnlySoManyUnsavedGamesAreKept(t *testing.T) {
	k := newSavedKit(t)
	k.down = true
	for range maxUnsaved + 2 {
		g := k.startGame(2)
		k.h.Close(g.snap(1).GameID)
		k.clock = k.clock.Add(time.Millisecond)
	}
	if n := k.h.Unsaved(); n != maxUnsaved {
		t.Fatalf("%d waiting", n)
	}
}

func TestShuttingDownSavesGamesInProgress(t *testing.T) {
	k := newSavedKit(t)
	k.startGame(2)
	ctx, stop := context.WithCancel(context.Background())
	stop()
	k.h.Run(ctx)
	if len(k.saved) != 1 || k.saved[0].Game.Ended != EndShutdown {
		t.Fatalf("%+v", k.saved)
	}
}

func TestStaffSeeAStartedRoomByScore(t *testing.T) {
	k := newSavedKit(t)
	g := k.startGame(3)
	id := g.snap(1).GameID
	order := func() (ids []int64) {
		d, _ := k.h.Detail(id)
		for _, p := range d.Players {
			ids = append(ids, p.UserID)
		}
		return ids
	}
	k.advance(500 * time.Millisecond)
	g.answer(3, 0, 0, 500)
	k.advance(4500 * time.Millisecond)
	g.answer(2, 0, 0, 5000) // right, but slower than player 3
	if got := order(); !slices.Equal(got, []int64{1, 2, 3}) {
		t.Fatalf("before the reveal nothing is scored: %v", got)
	}
	g.answer(1, 0, 1, 500) // the last answer reveals the question
	if got := order(); !slices.Equal(got, []int64{3, 2, 1}) {
		t.Fatalf("after the reveal: %v", got)
	}
}
