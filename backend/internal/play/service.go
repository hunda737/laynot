package play

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
	"laynot/backend/internal/wallet"
)

// Starting values to tune with real data.
const (
	RoundTTL         = 2 * time.Hour        // an unfinished round older than this is dropped instead of resumed
	ReleaseDays      = question.ReleaseDays // a daily question joins the category pool this long after its day
	MinPlayable      = question.MinPlayable // a category with fewer servable questions is hidden from Topic Play
	CategoryNudgeAt  = 50                   // answers in one category in a day before "try something else"
	CategoryDayLimit = 150                  // answers in one category in a day, a wall only against abuse
	RunNudgeAt       = 20                   // answers in a row in one category before the fatigue nudge
	SwitchBonus      = 20                   // coins for moving to another category after the nudge
)

type Service struct {
	pool        *pgxpool.Pool
	wallet      *wallet.Service
	now         func() time.Time
	rand        func() float64
	minPlayable int
}

func NewService(pool *pgxpool.Pool, w *wallet.Service) *Service {
	return &Service{pool: pool, wallet: w, now: time.Now, rand: rand.Float64, minPlayable: MinPlayable}
}

// SetClock replaces the clock (tests only). The wallet service has its own clock.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// --- Shapes --------------------------------------------------------------------------------------

// RoundItem is a question as the player sees it: never with the answer.
type RoundItem struct {
	QuestionID string                `json:"questionId"`
	Level      string                `json:"level"`
	Text       question.Localized    `json:"text"`
	Choices    [4]question.Localized `json:"choices"`
	Picture    string                `json:"picture,omitempty"`
}

// RoundView is a round from its current question onwards. Items[0] is question number Idx.
type RoundView struct {
	RoundID    int64       `json:"roundId"`
	Category   string      `json:"category"`
	Mode       string      `json:"mode"`
	Level      string      `json:"level"` // the player's own level in this category
	Idx        int         `json:"idx"`
	Total      int         `json:"total"`
	Resumed    bool        `json:"resumed"`
	BonusCoins int         `json:"bonusCoins,omitempty"`
	Items      []RoundItem `json:"items"`
	Wallet     wallet.View `json:"wallet"`
}

type Summary struct {
	Correct  int    `json:"correct"`
	Answered int    `json:"answered"`
	Total    int    `json:"total"`
	XP       int    `json:"xp"`
	Coins    int    `json:"coins"`
	Status   string `json:"status"`
	Doubled  bool   `json:"doubled"`
}

type Nudge struct {
	Kind       string   `json:"kind"` // switch | fatigue
	BonusCoins int      `json:"bonusCoins,omitempty"`
	Suggest    []string `json:"suggest,omitempty"`
}

type AnswerResult struct {
	Idx         int                `json:"idx"`
	Mark        string             `json:"mark"`
	Pick        *int               `json:"pick"`
	CorrectPick *int               `json:"correctPick"` // nil when the question was skipped
	Fact        question.Localized `json:"fact"`
	XP          int                `json:"xp"`
	Coins       int                `json:"coins"`
	Wallet      wallet.View        `json:"wallet"`
	Level       string             `json:"level"`       // the player's own level after this answer
	LevelChange string             `json:"levelChange"` // up | down | ""
	CategoryXP  int                `json:"categoryXp"`
	Finished    bool               `json:"finished"`
	Status      string             `json:"status"`
	Summary     *Summary           `json:"summary"`
	Nudge       *Nudge             `json:"nudge"`
	Next        *RoundView         `json:"next"` // the following round, when the player can keep going
	Replayed    bool               `json:"replayed,omitempty"`
}

type HintResult struct {
	Removed []int       `json:"removed"` // display positions of two wrong choices (50/50)
	Wallet  wallet.View `json:"wallet"`
}

type DoubleResult struct {
	Coins   int         `json:"coins"` // the round's coins after doubling
	Doubled bool        `json:"doubled"`
	Wallet  wallet.View `json:"wallet"`
}

type TopicStat struct {
	ID         string             `json:"id"`
	SortOrder  int                `json:"sortOrder"`
	Icon       string             `json:"icon"`
	Color      string             `json:"color"`
	Name       question.Localized `json:"name"`
	Hidden     bool               `json:"hidden"` // in no new round; listed because the player has played it
	Level      string             `json:"level"`
	XP         int                `json:"xp"`
	Answered   int                `json:"answered"`
	Accuracy   float64            `json:"accuracy"`
	Streak     int                `json:"streak"`
	BestStreak int                `json:"bestStreak"`
	Playable   bool               `json:"playable"`
	UnseenLeft int                `json:"unseenLeft"`
}

// --- Rows ----------------------------------------------------------------------------------------

type roundItem struct {
	QuestionID string `json:"questionId"`
	Level      string `json:"level"`
}

type roundRow struct {
	ID        int64
	UserID    int64
	Category  string
	Mode      string
	Items     []roundItem
	Cursor    int
	Correct   int
	XP, Coins int
	Status    string
	Doubled   bool
	CreatedAt time.Time
}

var errRoundNotFound = httpx.NotFound("round not found")

func loadRound(ctx context.Context, q db.Querier, id, userID int64, forUpdate bool) (*roundRow, error) {
	sql := `SELECT id, user_id, category_id, mode, items, cursor, correct, xp, coins, status, doubled, created_at
		FROM topic_rounds WHERE id = $1 AND user_id = $2`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	var r roundRow
	var items []byte
	err := q.QueryRow(ctx, sql, id, userID).Scan(&r.ID, &r.UserID, &r.Category, &r.Mode, &items, &r.Cursor,
		&r.Correct, &r.XP, &r.Coins, &r.Status, &r.Doubled, &r.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errRoundNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, json.Unmarshal(items, &r.Items)
}

type content struct {
	SeenKey string
	Text    question.Localized
	Fact    question.Localized
	Choices [4]question.Localized
	Picture string
}

func loadContent(ctx context.Context, q db.Querier, ids []string) (map[string]*content, error) {
	rows, err := q.Query(ctx, `SELECT id, coalesce(group_id, id), text, fact, choices, picture FROM questions WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]*content{}
	for rows.Next() {
		var id string
		var c content
		var text, fact, choices []byte
		if err := rows.Scan(&id, &c.SeenKey, &text, &fact, &choices, &c.Picture); err != nil {
			return nil, err
		}
		if err := errors.Join(json.Unmarshal(text, &c.Text), json.Unmarshal(fact, &c.Fact),
			json.Unmarshal(choices, &c.Choices)); err != nil {
			return nil, err
		}
		out[id] = &c
	}
	return out, rows.Err()
}

// perm is the display order of a round's question: perm[k] is the original index shown at position k.
func perm(roundID int64, idx int) [4]int {
	return question.Permutation(fmt.Sprintf("topic:%d:%d", roundID, idx))
}

func correctPick(p [4]int) int {
	for k, o := range p {
		if o == 0 {
			return k
		}
	}
	return 0
}

type playerCat struct {
	Level    string
	Win      Window
	XP       int
	Answered int
	Correct  int
	Streak   int
	Best     int
	Day      string
	DayCount int
	dayToday string
	userID   int64
	category string
}

func loadPlayerCat(ctx context.Context, tx pgx.Tx, userID int64, category, today string) (*playerCat, error) {
	if _, err := tx.Exec(ctx, `INSERT INTO player_category (user_id, category_id) VALUES ($1, $2)
		ON CONFLICT DO NOTHING`, userID, category); err != nil {
		return nil, err
	}
	pc := &playerCat{userID: userID, category: category, dayToday: today}
	var day *string
	if err := tx.QueryRow(ctx, `SELECT level, recent_bits, recent_n, xp, answered, correct, streak, best_streak,
			day::text, day_count FROM player_category WHERE user_id = $1 AND category_id = $2`, userID, category).
		Scan(&pc.Level, &pc.Win.Bits, &pc.Win.N, &pc.XP, &pc.Answered, &pc.Correct, &pc.Streak, &pc.Best,
			&day, &pc.DayCount); err != nil {
		return nil, err
	}
	if day == nil || *day != today {
		pc.DayCount = 0
	}
	return pc, nil
}

func (pc *playerCat) save(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `UPDATE player_category SET level = $3, recent_bits = $4, recent_n = $5, xp = $6,
			answered = $7, correct = $8, streak = $9, best_streak = $10, day = $11::text::date, day_count = $12
		WHERE user_id = $1 AND category_id = $2`, pc.userID, pc.category, pc.Level, pc.Win.Bits, pc.Win.N, pc.XP,
		pc.Answered, pc.Correct, pc.Streak, pc.Best, pc.dayToday, pc.DayCount)
	return err
}

// --- Which questions a player may be served ----------------------------------------------------------

// servable is the pool Topic Play draws from: published, not expired, and not held back for the Daily
// Challenge. A daily question joins the pool ReleaseDays after its day, unless it is scheduled again.
// Placeholders: $2 now, $3 today (text), $4 ReleaseDays.
var servable = question.ServableSQL("$2", "$3", "$4")

func (s *Service) candidates(ctx context.Context, q db.Querier, userID int64, category, today string, now time.Time) ([]Candidate, error) {
	rows, err := q.Query(ctx, `SELECT q.id, coalesce(q.group_id, q.id),
			CASE WHEN NOT q.level_locked AND q.measured_level IS NOT NULL THEN q.measured_level ELSE q.difficulty END,
			coalesce(q.tags[1], ''), coalesce(st.shown, 0),
			ps.user_id IS NOT NULL, coalesce(ps.last_seen_at, 'epoch'), coalesce(ps.last_correct, false)
		FROM questions q
		LEFT JOIN question_stats st ON st.question_id = q.id
		LEFT JOIN player_seen ps ON ps.user_id = $1 AND ps.seen_key = coalesce(q.group_id, q.id)
		WHERE q.category_id = $5 AND `+servable+client.NoPictures(ctx), userID, now, today, ReleaseDays, category)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Candidate, error) {
		var c Candidate
		err := row.Scan(&c.ID, &c.SeenKey, &c.Level, &c.Subtopic, &c.Shown, &c.Seen, &c.LastSeenAt, &c.LastCorrect)
		return c, err
	})
}

// --- Starting a round -----------------------------------------------------------------------------

func normalizeMode(mode string) (string, error) {
	switch mode {
	case "", "auto", "mixed":
		return "auto", nil
	case "easy", "medium", "hard":
		return mode, nil
	}
	return "", httpx.BadRequest("mode_invalid", "mode must be auto, easy, medium or hard")
}

func noLives(v wallet.View) error {
	e := httpx.Conflict("no_lives", "you are out of lives")
	if v.NextLifeAt != nil {
		e = e.With("nextLifeAt", v.NextLifeAt)
	}
	return e
}

// StartRound returns the round the player is in the middle of, or builds a new one.
func (s *Service) StartRound(ctx context.Context, userID int64, category, mode string) (*RoundView, error) {
	mode, err := normalizeMode(mode)
	if err != nil {
		return nil, err
	}
	var view *RoundView
	var shown []string
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		now := s.now()
		today := s.wallet.Today()

		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, category).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return httpx.NotFound("no such category")
		}
		if w.Lives.Lives == 0 {
			if err := w.Save(ctx, tx); err != nil {
				return err
			}
			return noLives(w.View(now))
		}

		// Resume the round in progress when it is the same one the player is asking for.
		var openID int64
		err = tx.QueryRow(ctx, `SELECT id FROM topic_rounds WHERE user_id = $1 AND status = 'open'
			AND category_id = $2 AND mode = $3 AND created_at > $4 AND cursor < jsonb_array_length(items)
			ORDER BY id DESC LIMIT 1`, userID, category, mode, now.Add(-RoundTTL)).Scan(&openID)
		if err == nil {
			r, err := loadRound(ctx, tx, openID, userID, false)
			if err != nil {
				return err
			}
			pc, err := loadPlayerCat(ctx, tx, userID, category, today)
			if err != nil {
				return err
			}
			if view, err = s.view(ctx, tx, r, pc.Level, w.View(now)); err != nil {
				return err
			}
			view.Resumed = true
			return w.Save(ctx, tx)
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		// Anything else still open is dropped. Questions are only marked seen when answered, so
		// nothing is lost.
		if _, err := tx.Exec(ctx, `UPDATE topic_rounds SET status = 'abandoned', finished_at = $2
			WHERE user_id = $1 AND status = 'open'`, userID, now); err != nil {
			return err
		}

		bonus := 0
		if w.BonusPending > 0 && w.RunCategory != nil && *w.RunCategory != category {
			bonus = w.BonusPending
			if err := w.Earn(ctx, tx, "switch_bonus", bonus, category); err != nil {
				return err
			}
			w.BonusPending = 0
		}
		view, err = s.buildRound(ctx, tx, w, userID, category, mode, today, now, &shown)
		if err != nil {
			return err
		}
		view.BonusCoins = bonus
		view.Wallet = w.View(now)
		return w.Save(ctx, tx)
	})
	if err == nil {
		s.countShown(ctx, shown)
	}
	return view, err
}

// buildRound picks and stores a new round. The caller holds the wallet lock.
// buildRound picks and stores a new round, and adds its question ids to shown so the caller can count the
// impressions once the transaction is over (see countShown).
func (s *Service) buildRound(ctx context.Context, tx pgx.Tx, w *wallet.Wallet, userID int64, category, mode, today string,
	now time.Time, shown *[]string) (*RoundView, error) {
	pc, err := loadPlayerCat(ctx, tx, userID, category, today)
	if err != nil {
		return nil, err
	}
	if pc.DayCount >= CategoryDayLimit {
		return nil, httpx.NewError(http.StatusTooManyRequests, "category_rest", "that's plenty of this category for today, try another")
	}
	cands, err := s.candidates(ctx, tx, userID, category, today, now)
	if err != nil {
		return nil, err
	}
	if len(cands) < s.minPlayable {
		return nil, httpx.Conflict("category_unavailable", "this category doesn't have enough questions yet")
	}
	picks := BuildRound(mode, pc.Level, cands, now, s.rand)
	if len(picks) == 0 {
		return nil, httpx.Conflict("no_questions", "no questions are available right now")
	}
	items := make([]roundItem, len(picks))
	ids := make([]string, len(picks))
	for i, p := range picks {
		items[i] = roundItem{QuestionID: p.ID, Level: p.Level}
		ids[i] = p.ID
	}
	b, _ := json.Marshal(items)
	r := &roundRow{UserID: userID, Category: category, Mode: mode, Items: items, Status: "open"}
	if err := tx.QueryRow(ctx, `INSERT INTO topic_rounds (user_id, category_id, mode, items, created_at)
		VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`, userID, category, mode, b, now).Scan(&r.ID, &r.CreatedAt); err != nil {
		return nil, err
	}
	*shown = append(*shown, ids...)
	return s.view(ctx, tx, r, pc.Level, w.View(now))
}

// countShown adds one impression to each question that was just put in a round. It runs after the round's
// transaction, as one statement that takes its row locks in a fixed order. Counting inside the transaction
// would hold many question_stats rows at once, and two players starting rounds with some of the same
// questions in a different order could deadlock. A missed count only nudges the weighting, so a failure
// is logged and ignored.
func (s *Service) countShown(ctx context.Context, ids []string) {
	if len(ids) == 0 {
		return
	}
	if _, err := s.pool.Exec(ctx, `INSERT INTO question_stats (question_id, shown, updated_at)
		SELECT id, 1, $2 FROM unnest($1::text[]) AS id ORDER BY id
		ON CONFLICT (question_id) DO UPDATE SET shown = question_stats.shown + 1, updated_at = $2`, ids, s.now()); err != nil {
		slog.WarnContext(ctx, "counting question impressions", "err", err)
	}
}

func (s *Service) view(ctx context.Context, q db.Querier, r *roundRow, own string, wv wallet.View) (*RoundView, error) {
	ids := make([]string, 0, len(r.Items))
	for _, it := range r.Items[r.Cursor:] {
		ids = append(ids, it.QuestionID)
	}
	content, err := loadContent(ctx, q, ids)
	if err != nil {
		return nil, err
	}
	v := &RoundView{RoundID: r.ID, Category: client.Category(ctx, r.Category), Mode: r.Mode, Level: own, Idx: r.Cursor,
		Total: len(r.Items), Wallet: wv, Items: []RoundItem{}}
	for i := r.Cursor; i < len(r.Items); i++ {
		it := r.Items[i]
		c := content[it.QuestionID]
		if c == nil {
			return nil, fmt.Errorf("round %d: question %s is gone", r.ID, it.QuestionID)
		}
		if c.Picture != "" && !client.Current(ctx) {
			return nil, client.ErrUpdate()
		}
		p := perm(r.ID, i)
		ri := RoundItem{QuestionID: it.QuestionID, Level: it.Level, Text: c.Text, Picture: c.Picture}
		for k := range p {
			ri.Choices[k] = c.Choices[p[k]]
		}
		v.Items = append(v.Items, ri)
	}
	return v, nil
}

// --- Answering ------------------------------------------------------------------------------------

func validRequestID(id string) error {
	if id == "" || len(id) > 64 {
		return httpx.BadRequest("request_id_invalid", "requestId is required (up to 64 characters)")
	}
	return nil
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// Answer scores the player's pick (a display position, or nil for "time ran out") for the round's
// current question. The server decides whether it was right and what it pays.
func (s *Service) Answer(ctx context.Context, userID, roundID int64, idx int, pick *int, requestID string) (*AnswerResult, error) {
	if err := validRequestID(requestID); err != nil {
		return nil, err
	}
	if pick != nil && (*pick < 0 || *pick > 3) {
		return nil, httpx.BadRequest("pick_invalid", "pick must be 0 to 3 or null")
	}
	var res *AnswerResult
	var shown []string
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		r, err := loadRound(ctx, tx, roundID, userID, true)
		if err != nil {
			return err
		}
		now := s.now()
		today := s.wallet.Today()

		// A retry of an answer already stored gets the same result back.
		var storedReq *string
		var storedPick *int
		var storedMark string
		var storedXP, storedCoins int
		err = tx.QueryRow(ctx, `SELECT request_id, pick, mark, xp, coins FROM topic_answers
			WHERE round_id = $1 AND idx = $2`, roundID, idx).Scan(&storedReq, &storedPick, &storedMark, &storedXP, &storedCoins)
		if err == nil {
			if storedReq == nil || *storedReq != requestID {
				return httpx.Conflict("already_answered", "that question was already answered")
			}
			res, err = s.replay(ctx, tx, r, w, idx, storedPick, storedMark, storedXP, storedCoins, now, today)
			return err
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		if r.Status != "open" {
			return httpx.Conflict("round_closed", "this round is over")
		}
		if idx != r.Cursor || idx >= len(r.Items) {
			return httpx.Conflict("out_of_order", fmt.Sprintf("the question waiting for an answer is %d", r.Cursor))
		}
		if w.Lives.Lives == 0 {
			return noLives(w.View(now))
		}

		item := r.Items[idx]
		content, err := loadContent(ctx, tx, []string{item.QuestionID})
		if err != nil {
			return err
		}
		c := content[item.QuestionID]
		p := perm(r.ID, idx)
		correct := pick != nil && p[*pick] == 0
		mark := "timeout"
		if pick != nil {
			mark = "wrong"
			if correct {
				mark = "correct"
			}
		}
		xp, coins := 0, 0
		if correct {
			xp, coins = wallet.XPByLevel[item.Level], wallet.CoinsByLevel[item.Level]
		}

		if _, err := tx.Exec(ctx, `INSERT INTO topic_answers (round_id, idx, question_id, answered_at, pick, mark, xp, coins, request_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, roundID, idx, item.QuestionID, now, pick, mark, xp, coins, requestID); err != nil {
			if isUniqueViolation(err) {
				return httpx.Conflict("request_reused", "that requestId was already used for another question")
			}
			return err
		}

		// What the player has seen, and what everyone's answers say about the question.
		var first bool
		if err := tx.QueryRow(ctx, `INSERT INTO player_seen (user_id, seen_key, question_id, first_seen_at, last_seen_at, last_correct, source)
			VALUES ($1, $2, $3, $4, $4, $5, 'topic')
			ON CONFLICT (user_id, seen_key) DO UPDATE SET last_seen_at = $4, times = player_seen.times + 1,
				last_correct = $5, question_id = $3
			RETURNING (xmax = 0)`, userID, c.SeenKey, item.QuestionID, now, correct).Scan(&first); err != nil {
			return err
		}
		n := func(b bool) int {
			if b {
				return 1
			}
			return 0
		}
		if _, err := tx.Exec(ctx, `INSERT INTO question_stats (question_id, answered, correct, first_answered, first_correct, updated_at)
			VALUES ($1, 1, $2, $3, $4, $5)
			ON CONFLICT (question_id) DO UPDATE SET answered = question_stats.answered + 1,
				correct = question_stats.correct + $2, first_answered = question_stats.first_answered + $3,
				first_correct = question_stats.first_correct + $4, updated_at = $5`,
			item.QuestionID, n(correct), n(first), n(first && correct), now); err != nil {
			return err
		}

		// The player's standing in this category.
		pc, err := loadPlayerCat(ctx, tx, userID, r.Category, today)
		if err != nil {
			return err
		}
		change := ""
		pc.Answered++
		pc.DayCount++
		if correct {
			pc.Correct++
			pc.XP += xp
			pc.Streak++
			pc.Best = max(pc.Best, pc.Streak)
		} else {
			pc.Streak = 0
		}
		if r.Mode == "auto" && item.Level == pc.Level {
			pc.Level, pc.Win, change = Advance(pc.Level, pc.Win, correct)
		}
		if err := pc.save(ctx, tx); err != nil {
			return err
		}

		// The wallet: a wrong answer costs a life, a right one pays.
		if correct {
			if err := w.Earn(ctx, tx, "topic_correct", coins, fmt.Sprintf("round:%d:%d", r.ID, idx)); err != nil {
				return err
			}
			w.XPTotal += xp
		} else {
			w.LoseLife(now)
			if _, err := wallet.Record(ctx, tx, userID, "topic_life", 0, -1, fmt.Sprintf("round:%d:%d", r.ID, idx), ""); err != nil {
				return err
			}
		}
		if w.RunCategory != nil && *w.RunCategory == r.Category {
			w.RunLength++
		} else {
			cat := r.Category
			w.RunCategory, w.RunLength = &cat, 1
		}

		r.Cursor++
		r.XP += xp
		r.Coins += coins
		if correct {
			r.Correct++
		}
		res = &AnswerResult{Idx: idx, Mark: mark, Pick: pick, Fact: c.Fact, XP: xp, Coins: coins,
			Level: pc.Level, LevelChange: change, CategoryXP: pc.XP}
		cp := correctPick(p)
		res.CorrectPick = &cp
		return s.closeStep(ctx, tx, r, w, pc, res, now, today, &shown)
	})
	if err == nil {
		s.countShown(ctx, shown)
	}
	return res, err
}

// closeStep finishes the bookkeeping shared by answering and skipping: it moves the round forward,
// ends it when it is over, and fills in the summary, nudges and the next round.
func (s *Service) closeStep(ctx context.Context, tx pgx.Tx, r *roundRow, w *wallet.Wallet, pc *playerCat,
	res *AnswerResult, now time.Time, today string, shown *[]string) error {
	status := "open"
	switch {
	case w.Lives.Lives == 0:
		status = "out_of_lives"
	case r.Cursor >= len(r.Items):
		status = "finished"
	}
	r.Status = status
	var finished any
	if status != "open" {
		finished = now
	}
	if _, err := tx.Exec(ctx, `UPDATE topic_rounds SET cursor = $2, correct = $3, xp = $4, coins = $5, status = $6,
		finished_at = $7 WHERE id = $1`, r.ID, r.Cursor, r.Correct, r.XP, r.Coins, status, finished); err != nil {
		return err
	}
	res.Status = status
	res.Finished = status != "open"
	if res.Finished {
		res.Summary = &Summary{Correct: r.Correct, Answered: r.Cursor, Total: len(r.Items), XP: r.XP, Coins: r.Coins,
			Status: status, Doubled: r.Doubled}
		// Nudges, not walls: they fire once, in the round that crosses the line.
		answered := r.Cursor
		switch {
		case pc.DayCount >= CategoryNudgeAt && pc.DayCount-answered < CategoryNudgeAt:
			suggest, err := s.suggest(ctx, tx, r.UserID, r.Category, today, now)
			if err != nil {
				return err
			}
			w.BonusPending = SwitchBonus
			res.Nudge = &Nudge{Kind: "switch", BonusCoins: SwitchBonus, Suggest: suggest}
		case w.RunLength >= RunNudgeAt && w.RunLength-answered < RunNudgeAt:
			suggest, err := s.suggest(ctx, tx, r.UserID, r.Category, today, now)
			if err != nil {
				return err
			}
			res.Nudge = &Nudge{Kind: "fatigue", Suggest: suggest}
		}
		// The next round comes with the answer when the player can carry on, which saves a request.
		if status == "finished" && pc.DayCount < CategoryDayLimit {
			next, err := s.buildRound(ctx, tx, w, r.UserID, r.Category, r.Mode, today, now, shown)
			if err == nil {
				res.Next = next
			} else {
				var apiErr *httpx.Error
				if !errors.As(err, &apiErr) {
					return err
				}
			}
		}
	}
	res.Wallet = w.View(now)
	if res.Next != nil {
		res.Next.Wallet = res.Wallet
	}
	return w.Save(ctx, tx)
}

// replay rebuilds the result of an answer that was already stored.
func (s *Service) replay(ctx context.Context, tx pgx.Tx, r *roundRow, w *wallet.Wallet, idx int, pick *int, mark string,
	xp, coins int, now time.Time, today string) (*AnswerResult, error) {
	item := r.Items[idx]
	content, err := loadContent(ctx, tx, []string{item.QuestionID})
	if err != nil {
		return nil, err
	}
	pc, err := loadPlayerCat(ctx, tx, r.UserID, r.Category, today)
	if err != nil {
		return nil, err
	}
	res := &AnswerResult{Idx: idx, Mark: mark, Pick: pick, XP: xp, Coins: coins, Replayed: true,
		Level: pc.Level, CategoryXP: pc.XP, Status: r.Status, Finished: r.Status != "open", Wallet: w.View(now)}
	if mark != "skipped" {
		cp := correctPick(perm(r.ID, idx))
		res.CorrectPick = &cp
		res.Fact = content[item.QuestionID].Fact
	}
	if res.Finished {
		res.Summary = &Summary{Correct: r.Correct, Answered: r.Cursor, Total: len(r.Items), XP: r.XP, Coins: r.Coins,
			Status: r.Status, Doubled: r.Doubled}
	}
	return res, w.Save(ctx, tx)
}

// suggest names up to three other categories to try, the ones this player has played least first.
func (s *Service) suggest(ctx context.Context, tx pgx.Tx, userID int64, current, today string, now time.Time) ([]string, error) {
	stats, err := s.topicStats(ctx, tx, userID, today, now)
	if err != nil {
		return nil, err
	}
	var others []TopicStat
	for _, t := range stats {
		if t.ID != current && t.Playable && t.UnseenLeft > 0 {
			others = append(others, t)
		}
	}
	for i := 1; i < len(others); i++ { // insertion sort by answered, the list is tiny
		for j := i; j > 0 && others[j].Answered < others[j-1].Answered; j-- {
			others[j], others[j-1] = others[j-1], others[j]
		}
	}
	out := []string{}
	for _, t := range others[:min(3, len(others))] {
		out = append(out, t.ID)
	}
	return out, nil
}

// --- Hints ----------------------------------------------------------------------------------------

// Hint spends coins on help with the round's current question.
//
//	fifty  returns two wrong choices to hide
//	skip   moves past the question without losing a life or earning anything
func (s *Service) Hint(ctx context.Context, userID, roundID int64, kind, requestID string) (*HintResult, *AnswerResult, error) {
	cost, ok := wallet.HintCost[kind]
	if !ok {
		return nil, nil, httpx.BadRequest("hint_invalid", "type must be fifty or skip")
	}
	if err := validRequestID(requestID); err != nil {
		return nil, nil, err
	}
	var hint *HintResult
	var skipped *AnswerResult
	var shown []string
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		r, err := loadRound(ctx, tx, roundID, userID, true)
		if err != nil {
			return err
		}
		now := s.now()
		today := s.wallet.Today()

		if kind == wallet.HintSkip {
			// A retried skip returns the stored one.
			var idx int
			err := tx.QueryRow(ctx, `SELECT idx FROM topic_answers WHERE round_id = $1 AND request_id = $2`, roundID, requestID).Scan(&idx)
			if err == nil {
				skipped, err = s.replay(ctx, tx, r, w, idx, nil, "skipped", 0, 0, now, today)
				return err
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if r.Status != "open" || r.Cursor >= len(r.Items) {
			return httpx.Conflict("round_closed", "this round is over")
		}
		idx := r.Cursor
		item := r.Items[idx]
		p := perm(r.ID, idx)

		applied, err := w.Spend(ctx, tx, "hint_"+kind, cost, fmt.Sprintf("round:%d:%d", r.ID, idx), requestID)
		if err != nil {
			return err
		}
		if kind == wallet.HintFifty {
			// The same two choices for the same question, so a retry can't be used to reroll them.
			order := question.Permutation(fmt.Sprintf("fifty:%d:%d", r.ID, idx))
			removed := []int{}
			for _, k := range order {
				if k != correctPick(p) && len(removed) < 2 {
					removed = append(removed, k)
				}
			}
			hint = &HintResult{Removed: removed, Wallet: w.View(now)}
			return w.Save(ctx, tx)
		}
		if !applied {
			return httpx.Conflict("request_reused", "that requestId was already used")
		}

		content, err := loadContent(ctx, tx, []string{item.QuestionID})
		if err != nil {
			return err
		}
		c := content[item.QuestionID]
		if _, err := tx.Exec(ctx, `INSERT INTO topic_answers (round_id, idx, question_id, answered_at, mark, request_id)
			VALUES ($1, $2, $3, $4, 'skipped', $5)`, roundID, idx, item.QuestionID, now, requestID); err != nil {
			return err
		}
		// A skipped question counts as seen (it shouldn't come straight back) but not as an answer.
		if _, err := tx.Exec(ctx, `INSERT INTO player_seen (user_id, seen_key, question_id, first_seen_at, last_seen_at, last_correct, source)
			VALUES ($1, $2, $3, $4, $4, false, 'topic')
			ON CONFLICT (user_id, seen_key) DO UPDATE SET last_seen_at = $4, times = player_seen.times + 1`,
			userID, c.SeenKey, item.QuestionID, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO question_stats (question_id, skips, updated_at) VALUES ($1, 1, $2)
			ON CONFLICT (question_id) DO UPDATE SET skips = question_stats.skips + 1, updated_at = $2`, item.QuestionID, now); err != nil {
			return err
		}
		pc, err := loadPlayerCat(ctx, tx, userID, r.Category, today)
		if err != nil {
			return err
		}
		r.Cursor++
		skipped = &AnswerResult{Idx: idx, Mark: "skipped", Level: pc.Level, CategoryXP: pc.XP}
		return s.closeStep(ctx, tx, r, w, pc, skipped, now, today, &shown)
	})
	if err == nil {
		s.countShown(ctx, shown)
	}
	return hint, skipped, err
}

// --- Doubling -------------------------------------------------------------------------------------

// Double pays the round's coins a second time after a rewarded ad. It works once per round and uses
// one of the day's ads.
func (s *Service) Double(ctx context.Context, userID, roundID int64, requestID string) (*DoubleResult, error) {
	if err := validRequestID(requestID); err != nil {
		return nil, err
	}
	var res *DoubleResult
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		w, err := s.wallet.Lock(ctx, tx, userID)
		if err != nil {
			return err
		}
		r, err := loadRound(ctx, tx, roundID, userID, true)
		if err != nil {
			return err
		}
		now := s.now()
		if r.Status == "open" {
			return httpx.Conflict("round_open", "finish the round first")
		}
		if r.Coins == 0 {
			return httpx.Conflict("nothing_to_double", "this round earned no coins")
		}
		if !r.Doubled {
			if err := s.wallet.AdsAllowed(); err != nil {
				return err
			}
			if w.AdsUsed >= wallet.AdDailyCap {
				return httpx.NewError(http.StatusTooManyRequests, "ad_cap", "no more rewarded ads today")
			}
			ok, err := wallet.Record(ctx, tx, userID, "round_double", r.Coins, 0, fmt.Sprintf("round:%d", r.ID), requestID)
			if err != nil {
				return err
			}
			if ok {
				w.Coins += r.Coins
				w.AdsUsed++
				r.Doubled = true
				if _, err := tx.Exec(ctx, `UPDATE topic_rounds SET doubled = true WHERE id = $1`, r.ID); err != nil {
					return err
				}
			}
		}
		res = &DoubleResult{Coins: r.Coins * 2, Doubled: true, Wallet: w.View(now)}
		return w.Save(ctx, tx)
	})
	return res, err
}

// --- The category list ---------------------------------------------------------------------------

// Topics lists the categories with this player's standing in each. A hidden one is only there for a player who
// has played it, whose results stay.
func (s *Service) Topics(ctx context.Context, userID int64) ([]TopicStat, error) {
	list, err := s.topicStats(ctx, s.pool, userID, s.wallet.Today(), s.now())
	return slices.DeleteFunc(list, func(t TopicStat) bool { return t.Hidden && t.Answered == 0 }), err
}

func (s *Service) topicStats(ctx context.Context, q db.Querier, userID int64, today string, now time.Time) ([]TopicStat, error) {
	rows, err := q.Query(ctx, `SELECT c.id, c.sort_order, c.icon, c.color, c.name, c.hidden,
			coalesce(pc.level, 'easy'), coalesce(pc.xp, 0), coalesce(pc.answered, 0), coalesce(pc.correct, 0),
			coalesce(pc.streak, 0), coalesce(pc.best_streak, 0),
			count(DISTINCT coalesce(q.group_id, q.id)),
			count(DISTINCT coalesce(q.group_id, q.id)) FILTER (WHERE ps.user_id IS NULL)
		FROM categories c
		LEFT JOIN player_category pc ON pc.user_id = $1 AND pc.category_id = c.id
		LEFT JOIN questions q ON q.category_id = c.id AND `+servable+client.NoPictures(ctx)+`
		LEFT JOIN player_seen ps ON ps.user_id = $1 AND ps.seen_key = coalesce(q.group_id, q.id)
		GROUP BY c.id, pc.level, pc.xp, pc.answered, pc.correct, pc.streak, pc.best_streak
		ORDER BY c.sort_order`, userID, now, today, ReleaseDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TopicStat{}
	for rows.Next() {
		var t TopicStat
		var name []byte
		var correct, servableN int
		if err := rows.Scan(&t.ID, &t.SortOrder, &t.Icon, &t.Color, &name, &t.Hidden, &t.Level, &t.XP, &t.Answered, &correct,
			&t.Streak, &t.BestStreak, &servableN, &t.UnseenLeft); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(name, &t.Name); err != nil {
			return nil, err
		}
		if t.Answered > 0 {
			t.Accuracy = float64(correct) / float64(t.Answered)
		}
		t.Playable = servableN >= s.minPlayable
		if client.Knows(ctx, t.ID) {
			out = append(out, t)
		}
	}
	return out, rows.Err()
}
