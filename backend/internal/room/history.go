package room

// A started game is kept for staff once it ends. The hub copies it out under its lock (record); a goroutine
// of its own writes it (saveLoop), so a slow or failing database never holds up a game.

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
)

// How a started game ended.
const (
	EndFinished  = "finished"
	EndClosed    = "closed"    // by staff
	EndAbandoned = "abandoned" // everyone left
	EndShutdown  = "shutdown"  // the server stopped
)

const (
	// maxUnsaved is how many games wait for a database that is down before the oldest is given up.
	maxUnsaved  = 500
	saveTimeout = 5 * time.Second
	saveRetry   = 10 * time.Second
)

// HistoryGame is one ended game, as the staff list shows it.
type HistoryGame struct {
	ID       string  `json:"id"`
	Code     string  `json:"code"`
	HostID   int64   `json:"hostId"`
	HostName *string `json:"hostName"`
	Category string  `json:"category"`
	// PoolIDs and PoolNames are the pools the host chose. PoolID is the first, and PoolName all the names in
	// one text, for older copies of the portal.
	PoolIDs    []int64   `json:"poolIds"`
	PoolNames  []string  `json:"poolNames"`
	PoolID     *int64    `json:"poolId"`
	PoolName   string    `json:"poolName"`
	MaxPlayers int       `json:"maxPlayers"`
	Questions  int       `json:"questions"`
	CreatedAt  time.Time `json:"createdAt"`
	StartedAt  time.Time `json:"startedAt"`
	EndedAt    time.Time `json:"endedAt"`
	Ended      string    `json:"ended"`
	Players    int       `json:"players"`
}

// HistoryPlayer is one player's result. Rank is nil for a player who left.
type HistoryPlayer struct {
	UserID  int64   `json:"userId"`
	Name    *string `json:"name"`
	Host    bool    `json:"host"`
	Left    bool    `json:"left"`
	Rank    *int    `json:"rank"`
	Score   int     `json:"score"`
	Correct int     `json:"correct"`
	Coins   int     `json:"coins"`
}

// HistoryQuestion is how one question that was asked went.
type HistoryQuestion struct {
	Index      int                `json:"index"`
	QuestionID string             `json:"questionId"`
	Text       question.Localized `json:"text"`
	Right      int                `json:"right"`
	Wrong      int                `json:"wrong"`
	NoAnswer   int                `json:"noAnswer"`
}

// GameRecord is everything kept about one game. Players are in the order they joined.
type GameRecord struct {
	Game      HistoryGame       `json:"game"`
	Players   []HistoryPlayer   `json:"players"`
	Questions []HistoryQuestion `json:"questions"`
}

// record queues a started game for saving, once. It is called with the hub's lock held.
func (h *Hub) record(r *room, ended string, now time.Time) {
	if !r.started() || r.recorded || h.deps.Save == nil {
		return
	}
	r.recorded = true
	g := GameRecord{Game: HistoryGame{ID: r.id, Code: r.code, HostID: r.hostID, Category: r.topic.Category,
		MaxPlayers: r.max, Questions: len(r.questions), CreatedAt: r.createdAt, StartedAt: *r.startedAt, EndedAt: now,
		Ended: ended, Players: len(r.order)}}
	g.Game.PoolIDs = r.topic.Pools()
	if len(g.Game.PoolIDs) > 0 {
		g.Game.PoolID = &g.Game.PoolIDs[0]
	}
	ranks := map[string]int{}
	for _, st := range r.standings() {
		ranks[st.ID] = st.Rank
	}
	for _, id := range r.order {
		p := r.players[id]
		hp := HistoryPlayer{UserID: p.UserID, Host: p.host, Left: p.left}
		if p.Named {
			n := p.Name
			hp.Name = &n
		}
		hp.Score, hp.Correct = p.total(r.index)
		if rank, ok := ranks[p.Code]; ok {
			hp.Rank = &rank
			if ended == EndFinished { // no other ending pays
				hp.Coins = Coins(hp.Correct, rank)
			}
		}
		if p.host {
			g.Game.HostName = hp.Name
		}
		g.Players = append(g.Players, hp)
	}
	for i := 0; i <= r.index; i++ {
		q := HistoryQuestion{Index: i, QuestionID: r.questions[i].ID, Text: r.questions[i].Text}
		for _, id := range r.order {
			switch p := r.players[id]; {
			case p.answers[i] == nil:
				if !p.left {
					q.NoAnswer++
				}
			case p.answers[i].pick == 0:
				q.Right++
			default:
				q.Wrong++
			}
		}
		g.Questions = append(g.Questions, q)
	}

	h.unsaved = append(h.unsaved, &g)
	if len(h.unsaved) > maxUnsaved {
		slog.Error("giving up on saving a live room game", "game", h.unsaved[0].Game.ID)
		h.unsaved = h.unsaved[1:]
	}
	select {
	case h.toSave <- struct{}{}:
	default:
	}
}

// SaveHistory writes the games that are waiting. One that fails stays waiting.
func (h *Hub) SaveHistory(ctx context.Context) {
	h.mu.Lock()
	waiting := slices.Clone(h.unsaved)
	h.mu.Unlock()
	for _, g := range waiting {
		if ctx.Err() != nil {
			return
		}
		sctx, cancel := context.WithTimeout(ctx, saveTimeout)
		err := h.deps.Save(sctx, *g)
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("saving a live room game", "game", g.Game.ID, "err", err)
			}
			continue
		}
		h.mu.Lock()
		h.unsaved = slices.DeleteFunc(h.unsaved, func(o *GameRecord) bool { return o == g })
		h.mu.Unlock()
	}
}

// Unsaved is how many games are waiting to be written (tests and monitoring).
func (h *Hub) Unsaved() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.unsaved)
}

// saveLoop saves each game as it ends, and tries the ones that failed again.
func (h *Hub) saveLoop(ctx context.Context) {
	t := time.NewTicker(saveRetry)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-h.toSave:
		case <-t.C:
		}
		h.SaveHistory(ctx)
	}
}

// --- Database --------------------------------------------------------------------------------

// saveGame writes one game. Saving the same game again changes nothing.
func saveGame(ctx context.Context, pool *pgxpool.Pool, r GameRecord) error {
	return db.WithTx(ctx, pool, func(tx pgx.Tx) error {
		g := r.Game
		tag, err := tx.Exec(ctx, `INSERT INTO room_games (game_id, code, host_id, host_name, category, pool_id, pool_ids, pool_names, pool_name,
				max_players, question_count, created_at, started_at, ended_at, ended, player_count)
			SELECT $1, $2, $3, $4, $5, $6, p.ids, p.names, array_to_string(array_remove(p.names, ''), ' + '), $8, $9, $10, $11, $12, $13, $14
			FROM (SELECT coalesce(array_agg(c.id ORDER BY c.ord), '{}') AS ids, coalesce(array_agg(coalesce(lp.name, '') ORDER BY c.ord), '{}') AS names
				FROM unnest($7::bigint[]) WITH ORDINALITY AS c (id, ord) LEFT JOIN live_pools lp ON lp.id = c.id) p
			ON CONFLICT (game_id) DO NOTHING`,
			g.ID, g.Code, g.HostID, g.HostName, g.Category, g.PoolID, g.PoolIDs, g.MaxPlayers, g.Questions, g.CreatedAt, g.StartedAt,
			g.EndedAt, g.Ended, g.Players)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		for i, p := range r.Players {
			if _, err := tx.Exec(ctx, `INSERT INTO room_game_players (game_id, user_id, name, host, left_early, rank, score, correct, coins, join_order)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
				g.ID, p.UserID, p.Name, p.Host, p.Left, p.Rank, p.Score, p.Correct, p.Coins, i); err != nil {
				return err
			}
		}
		for _, q := range r.Questions {
			if _, err := tx.Exec(ctx, `INSERT INTO room_game_questions (game_id, idx, question_id, text, right_count, wrong_count, no_answer_count)
				VALUES ($1, $2, $3, $4, $5, $6, $7)`,
				g.ID, q.Index, q.QuestionID, q.Text, q.Right, q.Wrong, q.NoAnswer); err != nil {
				return err
			}
		}
		return nil
	})
}

const historyColumns = `game_id, code, host_id, host_name, category, pool_id, pool_ids, pool_names, pool_name, max_players, question_count,
	created_at, started_at, ended_at, ended, player_count`

func scanGame(row pgx.Row) (g HistoryGame, err error) {
	err = row.Scan(&g.ID, &g.Code, &g.HostID, &g.HostName, &g.Category, &g.PoolID, &g.PoolIDs, &g.PoolNames, &g.PoolName, &g.MaxPlayers, &g.Questions,
		&g.CreatedAt, &g.StartedAt, &g.EndedAt, &g.Ended, &g.Players)
	return g, err
}

// --- Staff -----------------------------------------------------------------------------------

// historyList is one page of ended games, the latest started first.
func (h *Handlers) historyList(w http.ResponseWriter, r *http.Request) error {
	page := httpx.Page(r)
	out := struct {
		Games []HistoryGame `json:"games"`
		Total int           `json:"total"`
		Page  int           `json:"page"`
	}{Games: []HistoryGame{}, Page: page}
	if err := h.pool.QueryRow(r.Context(), `SELECT count(*) FROM room_games`).Scan(&out.Total); err != nil {
		return err
	}
	if page <= out.Total/httpx.PageSize+1 { // a huge page number would overflow the offset
		rows, err := h.pool.Query(r.Context(), `SELECT `+historyColumns+` FROM room_games
			ORDER BY started_at DESC, game_id DESC LIMIT $1 OFFSET $2`, httpx.PageSize, (page-1)*httpx.PageSize)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			g, err := scanGame(rows)
			if err != nil {
				return err
			}
			out.Games = append(out.Games, g)
		}
		if err := rows.Err(); err != nil {
			return err
		}
	}
	return httpx.OK(w, out)
}

// historyGet is one ended game, its players by score.
func (h *Handlers) historyGet(w http.ResponseWriter, r *http.Request) error {
	ctx, id := r.Context(), r.PathValue("id")
	g, err := scanGame(h.pool.QueryRow(ctx, `SELECT `+historyColumns+` FROM room_games WHERE game_id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.NewError(http.StatusNotFound, "game_not_found", "there is no record of that game")
	}
	if err != nil {
		return err
	}
	out := GameRecord{Game: g, Players: []HistoryPlayer{}, Questions: []HistoryQuestion{}}

	players, err := h.pool.Query(ctx, `SELECT user_id, name, host, left_early, rank, score, correct, coins FROM room_game_players
		WHERE game_id = $1 ORDER BY score DESC, correct DESC, join_order`, id)
	if err != nil {
		return err
	}
	defer players.Close()
	for players.Next() {
		var p HistoryPlayer
		if err := players.Scan(&p.UserID, &p.Name, &p.Host, &p.Left, &p.Rank, &p.Score, &p.Correct, &p.Coins); err != nil {
			return err
		}
		out.Players = append(out.Players, p)
	}
	if err := players.Err(); err != nil {
		return err
	}

	questions, err := h.pool.Query(ctx, `SELECT idx, question_id, text, right_count, wrong_count, no_answer_count FROM room_game_questions
		WHERE game_id = $1 ORDER BY idx`, id)
	if err != nil {
		return err
	}
	defer questions.Close()
	for questions.Next() {
		var q HistoryQuestion
		if err := questions.Scan(&q.Index, &q.QuestionID, &q.Text, &q.Right, &q.Wrong, &q.NoAnswer); err != nil {
			return err
		}
		out.Questions = append(out.Questions, q)
	}
	if err := questions.Err(); err != nil {
		return err
	}
	return httpx.OK(w, out)
}
