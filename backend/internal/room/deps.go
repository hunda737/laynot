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

		// Questions come from the room's topic, filled up from the general pool (never a Daily Challenge or
		// another pool's question). Each carries its content, so the room keeps what it was opened with.
		Questions: func(ctx context.Context, topic question.LiveTopic, n int) ([]Question, error) {
			list, err := questions.LiveQuestions(ctx, topic, n)
			if err != nil {
				return nil, err
			}
			out := make([]Question, len(list))
			for i, q := range list {
				out[i] = Question{ID: q.ID, Order: rand.Perm(4), Category: q.Category, Difficulty: q.Difficulty,
					Text: q.Text, Choices: q.Choices, Fact: q.Fact, Picture: q.Picture}
			}
			return out, nil
		},

		Save: func(ctx context.Context, g GameRecord) error { return saveGame(ctx, pool, g) },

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
