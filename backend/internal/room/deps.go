package room

import (
	"context"
	"fmt"
	"math/rand/v2"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
	"laynot/backend/internal/referral"
	"laynot/backend/internal/wallet"
)

// DefaultName is what a player with no display name is called.
const DefaultName = "Player"

// CleanName trims a name to what a room shows, or returns "" when nothing is left.
func CleanName(s string) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > maxNameRunes {
		s = string([]rune(s)[:maxNameRunes])
	}
	return strings.TrimSpace(s)
}

// ramp is how many questions of each level a game has, easy to hard (scaleRamp(7) in the app).
var ramp = []struct {
	level string
	n     int
}{{"easy", 2}, {"medium", 3}, {"hard", 2}}

// NewDeps is the hub's wiring to the database, the question bank and the wallet.
func NewDeps(pool *pgxpool.Pool, questions *question.Service, w *wallet.Service) Deps {
	return Deps{
		Identity: func(ctx context.Context, userID int64) (Identity, error) {
			var name string
			if err := pool.QueryRow(ctx, `SELECT display_name FROM users WHERE id = $1`, userID).Scan(&name); err != nil {
				return Identity{}, err
			}
			code, err := referral.EnsureCode(ctx, pool, userID)
			if err != nil {
				return Identity{}, err
			}
			id := Identity{UserID: userID, Code: code, Name: CleanName(name)}
			id.Named = id.Name != ""
			if !id.Named {
				id.Name = DefaultName
			}
			return id, nil
		},

		// Questions are chosen from the same pool as duels and practice: published, and never one reserved
		// for or scheduled in the Daily Challenge. A level that is short is made up from the others.
		Questions: func(ctx context.Context) ([]Question, error) {
			var ids []string
			for _, step := range ramp {
				got, err := questions.PickIDs(ctx, "", step.level, step.n)
				if err != nil {
					return nil, err
				}
				ids = append(ids, got...)
			}
			if len(ids) < Total {
				more, err := questions.PickIDs(ctx, "", "mixed", Total+len(ids))
				if err != nil {
					return nil, err
				}
				for _, id := range more {
					if len(ids) < Total && !contains(ids, id) {
						ids = append(ids, id)
					}
				}
			}
			if len(ids) < Total {
				return nil, httpx.Conflict("not_enough_questions", "there aren't enough questions for a room yet")
			}
			out := make([]Question, Total)
			for i, id := range ids[:Total] {
				out[i] = Question{ID: id, Order: rand.Perm(4)}
			}
			return out, nil
		},

		Pay: func(ctx context.Context, p Payout) error {
			return db.WithTx(ctx, pool, func(tx pgx.Tx) error {
				wl, err := w.Lock(ctx, tx, p.UserID)
				if err != nil {
					return err
				}
				ok, err := wallet.Record(ctx, tx, p.UserID, kindCoins, p.Coins, 0, "room:"+p.GameID, fmt.Sprintf("room:%s:%d", p.GameID, p.UserID))
				if err != nil {
					return err
				}
				if ok {
					wl.Coins += p.Coins
				}
				return wl.Save(ctx, tx)
			})
		},
	}
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
