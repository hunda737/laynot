package minigame

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/wallet"
)

type Service struct {
	pool   *pgxpool.Pool
	wallet *wallet.Service
	tz     *time.Location
	now    func() time.Time
}

func NewService(pool *pgxpool.Pool, w *wallet.Service, tz *time.Location) *Service {
	return &Service{pool: pool, wallet: w, tz: tz, now: time.Now}
}

// SetClock points the service at a clock (tests only). The wallet service has its own clock.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// today is the server's day, in DAILY_TZ. The phone's own day can differ, so the server decides.
func (s *Service) today() string { return s.now().In(s.tz).Format(time.DateOnly) }

func validRequestID(id string) error {
	if id == "" || len(id) > maxRequestID {
		return httpx.BadRequest("request_id_invalid", "requestId is required (up to 64 characters)")
	}
	return nil
}

func lookup(id string) (Game, error) {
	g, ok := Lookup(id)
	if !ok {
		return g, httpx.NewError(http.StatusNotFound, "game_unknown", "no such game")
	}
	return g, nil
}

func noLives(v wallet.View) error {
	e := httpx.Conflict("no_lives", "you are out of lives")
	if v.NextLifeAt != nil {
		e = e.With("nextLifeAt", v.NextLifeAt)
	}
	return e
}

// --- Today's state ---------------------------------------------------------------------------

type dayRow struct {
	game   string
	points int
	solved bool
	coins  int
}

// dayResults returns a day's results in the order they arrived.
func dayResults(ctx context.Context, q db.Querier, userID int64, day string) ([]dayRow, error) {
	rows, err := q.Query(ctx, `SELECT game, points, solved, coins FROM game_results
		WHERE user_id = $1 AND day = $2::text::date ORDER BY id`, userID, day)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []dayRow
	for rows.Next() {
		var r dayRow
		if err := rows.Scan(&r.game, &r.points, &r.solved, &r.coins); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func countedMap(rows []dayRow) (counted map[string]int, total int) {
	pts := make([]int, len(rows))
	for i, r := range rows {
		pts[i] = r.points
	}
	counted = map[string]int{}
	for i, c := range Counted(pts) {
		counted[rows[i].game] = c
		total += c
	}
	return counted, total
}

// State is today's progress: what each game has paid, how much of the points cap is used, and how many
// paid practice wins are left.
func (s *Service) State(ctx context.Context, userID int64) (*State, error) {
	day := s.today()
	view, err := s.wallet.Get(ctx, userID)
	if err != nil {
		return nil, err
	}
	rows, err := dayResults(ctx, s.pool, userID, day)
	if err != nil {
		return nil, err
	}
	counted, total := countedMap(rows)
	byGame := map[string]dayRow{}
	for _, r := range rows {
		byGame[r.game] = r
	}
	st := &State{Day: day, PointsCap: PointsCap, PointsToday: total, PointsLeft: PointsCap - total,
		CoinsPerSolve: DailySolveCoins, Games: make([]GameState, 0, len(Games)), Wallet: *view}
	for _, g := range Games {
		gs := GameState{ID: g.ID, MaxPoints: g.MaxPoints, Costs: g.Spends}
		if r, ok := byGame[g.ID]; ok {
			gs.Played, gs.Solved, gs.Points, gs.Coins, gs.Counted = true, r.solved, r.points, r.coins, counted[g.ID]
		}
		st.Games = append(st.Games, gs)
	}
	paid, err := paidWins(ctx, s.pool, userID, day)
	if err != nil {
		return nil, err
	}
	st.Practice = PracticeState{WinsPaidToday: paid, WinsPaidMax: PracticePaidWinsPerDay, Reward: PracticeReward}
	return st, nil
}

func paidWins(ctx context.Context, q db.Querier, userID int64, day string) (int, error) {
	var n int
	err := q.QueryRow(ctx, `SELECT count(*) FROM game_practice
		WHERE user_id = $1 AND day = $2::text::date AND status = 'won' AND coins > 0`, userID, day).Scan(&n)
	return n, err
}

// --- Spending --------------------------------------------------------------------------------

// Spend charges coins for something bought during a game. The charge is idempotent on requestId: a retry
// is not charged again and comes back with applied false. The id is namespaced by game and kind, because
// the ledger's request ids are unique across every endpoint and a clash would turn a charge into a no-op.
func (s *Service) Spend(ctx context.Context, userID int64, gameID, kind, requestID string) (*SpendResult, error) {
	g, err := lookup(gameID)
	if err != nil {
		return nil, err
	}
	cost, ok := g.Spends[kind]
	if !ok {
		return nil, httpx.BadRequest("spend_invalid", "that can't be bought in this game")
	}
	if err := validRequestID(requestID); err != nil {
		return nil, err
	}
	var out SpendResult
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		applied, err := w.Spend(ctx, tx, spendKind(g.ID, kind), cost, g.ID+":"+s.today(), "game:"+g.ID+":"+kind+":"+requestID)
		if errors.Is(err, wallet.ErrNotEnoughCoins) {
			return wallet.ErrNotEnoughCoins.With("coins", w.Coins).With("cost", cost)
		}
		if err != nil {
			return err
		}
		if err := w.Save(ctx, tx); err != nil {
			return err
		}
		out = SpendResult{Applied: applied, Wallet: w.View(s.now())}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// --- Daily results ---------------------------------------------------------------------------

// ResultInput is a finished daily game, as the phone reports it.
type ResultInput struct {
	Points    int    `json:"points"`
	Solved    bool   `json:"solved"`
	RequestID string `json:"requestId"`
}

// Result records a daily game. Only the first result of a game each day counts: it pays DailySolveCoins
// if solved, and a failed or abandoned game uses up the day too, as in the app. Any later result for the
// same game and day returns the stored one and pays nothing, so a retry or a second attempt is harmless.
func (s *Service) Result(ctx context.Context, userID int64, gameID string, in ResultInput) (*ResultView, error) {
	g, err := lookup(gameID)
	if err != nil {
		return nil, err
	}
	if err := validRequestID(in.RequestID); err != nil {
		return nil, err
	}
	if !g.ValidResult(in.Points, in.Solved) {
		return nil, httpx.BadRequest("result_invalid", "that isn't a result this game can produce")
	}
	var out ResultView
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		day, now := s.today(), s.now()
		coins := 0
		if in.Solved {
			coins = DailySolveCoins
		}
		var id int64
		err = tx.QueryRow(ctx, `INSERT INTO game_results (user_id, game, day, points, solved, coins, request_id)
			VALUES ($1, $2, $3::text::date, $4, $5, $6, $7)
			ON CONFLICT (user_id, game, day) DO NOTHING RETURNING id`,
			userID, g.ID, day, in.Points, in.Solved, coins, in.RequestID).Scan(&id)
		fresh := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if fresh && coins > 0 {
			// The ledger request id comes from the game and day, so the payout is once-only whatever the client sends.
			ok, err := wallet.Record(ctx, tx, userID, kindDaily, coins, 0, g.ID+":"+day, "game:"+g.ID+":result:"+day)
			if err != nil {
				return err
			}
			if ok {
				w.Coins += coins
			}
		}
		if fresh {
			if err := w.Save(ctx, tx); err != nil {
				return err
			}
		}
		rows, err := dayResults(ctx, tx, userID, day)
		if err != nil {
			return err
		}
		counted, total := countedMap(rows)
		for _, r := range rows {
			if r.game == g.ID {
				out = ResultView{Game: g.ID, Day: day, Points: r.points, Solved: r.solved, Coins: r.coins,
					Counted: counted[g.ID], PointsToday: total, Replayed: !fresh, Wallet: w.View(now)}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// --- Practice --------------------------------------------------------------------------------

// PracticeStart stakes a life and opens a session. A retry with the same requestId returns the same
// session without staking again.
func (s *Service) PracticeStart(ctx context.Context, userID int64, gameID, requestID string) (*Practice, error) {
	g, err := lookup(gameID)
	if err != nil {
		return nil, err
	}
	if err := validRequestID(requestID); err != nil {
		return nil, err
	}
	var out Practice
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		now := s.now()
		rid := g.ID + ":" + requestID
		var id int64
		err = tx.QueryRow(ctx, `INSERT INTO game_practice (user_id, game, day, request_id, started_at)
			VALUES ($1, $2, $3::text::date, $4, $5) ON CONFLICT (user_id, request_id) DO NOTHING RETURNING id`,
			userID, g.ID, s.today(), rid, now).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) { // a retry: hand back the session that exists
			var status string
			var coins int
			var capped bool
			if err := tx.QueryRow(ctx, `SELECT id, game, status, coins, capped FROM game_practice
				WHERE user_id = $1 AND request_id = $2`, userID, rid).Scan(&id, &out.Game, &status, &coins, &capped); err != nil {
				return err
			}
			out = Practice{PracticeID: id, Game: out.Game, Status: status, Coins: coins, Capped: capped, Wallet: w.View(now)}
			return nil
		}
		if err != nil {
			return err
		}
		if w.Lives.Lives == 0 {
			return noLives(w.View(now)) // the error rolls the session back
		}
		w.LoseLife(now)
		ref := "practice:" + strconv.FormatInt(id, 10)
		if _, err := wallet.Record(ctx, tx, userID, kindStake, 0, -1, ref, ref+":stake"); err != nil {
			return err
		}
		if err := w.Save(ctx, tx); err != nil {
			return err
		}
		out = Practice{PracticeID: id, Game: g.ID, Status: "open", Wallet: w.View(now)}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// PracticeResult closes a session once. A win gives the staked life back and pays PracticeReward coins,
// unless the player has already had PracticePaidWinsPerDay paid wins that day (then the life still comes
// back, with no coins). A loss pays nothing and the life stays lost. Calling it again returns the stored
// outcome.
func (s *Service) PracticeResult(ctx context.Context, userID int64, gameID string, practiceID int64, won bool) (*Practice, error) {
	g, err := lookup(gameID)
	if err != nil {
		return nil, err
	}
	var out Practice
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		now := s.now()
		var status, day string
		var coins int
		var capped bool
		err = tx.QueryRow(ctx, `SELECT status, day::text, coins, capped FROM game_practice
			WHERE id = $1 AND user_id = $2 AND game = $3 FOR UPDATE`, practiceID, userID, g.ID).Scan(&status, &day, &coins, &capped)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.NotFound("practice game not found")
		}
		if err != nil {
			return err
		}
		if status != "open" { // already closed: the stored outcome
			out = Practice{PracticeID: practiceID, Game: g.ID, Status: status, Coins: coins, Capped: capped, Wallet: w.View(now)}
			return nil
		}
		ref := "practice:" + strconv.FormatInt(practiceID, 10)
		status, coins, capped = "lost", 0, false
		if won {
			status = "won"
			before := w.Lives.Lives
			w.GainLife(now)
			if _, err := wallet.Record(ctx, tx, userID, kindRefund, 0, w.Lives.Lives-before, ref, ref+":refund"); err != nil {
				return err
			}
			paid, err := paidWins(ctx, tx, userID, day)
			if err != nil {
				return err
			}
			if paid >= PracticePaidWinsPerDay {
				capped = true
			} else {
				coins = PracticeReward
				if _, err := wallet.Record(ctx, tx, userID, kindPracWin, coins, 0, ref, ref+":win"); err != nil {
					return err
				}
				w.Coins += coins
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE game_practice SET status = $2, coins = $3, capped = $4, finished_at = $5 WHERE id = $1`,
			practiceID, status, coins, capped, now); err != nil {
			return err
		}
		if err := w.Save(ctx, tx); err != nil {
			return err
		}
		out = Practice{PracticeID: practiceID, Game: g.ID, Status: status, Coins: coins, Capped: capped, Wallet: w.View(now)}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}
