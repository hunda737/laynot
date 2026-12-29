package duel

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
	"laynot/backend/internal/referral"
	"laynot/backend/internal/wallet"
)

var inviteRE = regexp.MustCompile(`^[0-9a-z]{8}$`)

type Service struct {
	pool      *pgxpool.Pool
	questions *question.Service
	wallet    *wallet.Service
	now       func() time.Time
}

func NewService(pool *pgxpool.Pool, q *question.Service, w *wallet.Service) *Service {
	return &Service{pool: pool, questions: q, wallet: w, now: time.Now}
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }

func lock(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, lockKey)
	return err
}

func conflict(code, msg string) error { return httpx.Conflict(code, msg) }

func notFound() error { return httpx.NewError(http.StatusNotFound, "not_found", "duel not found") }

func expiredErr() error {
	return httpx.NewError(http.StatusGone, "duel_expired", "this duel has expired")
}

func voidedErr() error { return httpx.Conflict("duel_voided", "this duel was cancelled") }

// --- Stored duels ----------------------------------------------------------------------------

type stored struct {
	ID                   int64
	Invite               *string
	ChallengerID         int64
	OpponentID           *int64
	Open                 bool
	Category, Level      string
	Questions            []string
	CreatedAt, UpdatedAt time.Time
	ExpiresAt            time.Time
	CPlayed, OPlayed     *time.Time
	CScore, OScore       *int
	CAnswers, OAnswers   []Turn
	FinishedAt, VoidedAt *time.Time
	VoidNote             string
}

const storedCols = `id, invite, challenger_id, opponent_id, open, category, level, questions, created_at, updated_at, expires_at,
	challenger_played, challenger_score, challenger_answers, opponent_played, opponent_score, opponent_answers,
	finished_at, voided_at, void_note`

func scanStored(row pgx.Row) (*stored, error) {
	d := &stored{}
	var qs, ca, oa []byte
	err := row.Scan(&d.ID, &d.Invite, &d.ChallengerID, &d.OpponentID, &d.Open, &d.Category, &d.Level, &qs, &d.CreatedAt, &d.UpdatedAt, &d.ExpiresAt,
		&d.CPlayed, &d.CScore, &ca, &d.OPlayed, &d.OScore, &oa, &d.FinishedAt, &d.VoidedAt, &d.VoidNote)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(qs, &d.Questions); err != nil {
		return nil, err
	}
	if ca != nil {
		if err := json.Unmarshal(ca, &d.CAnswers); err != nil {
			return nil, err
		}
	}
	if oa != nil {
		if err := json.Unmarshal(oa, &d.OAnswers); err != nil {
			return nil, err
		}
	}
	return d, nil
}

func load(ctx context.Context, q db.Querier, id int64, forUpdate bool) (*stored, error) {
	sql := `SELECT ` + storedCols + ` FROM duels WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	d, err := scanStored(q.QueryRow(ctx, sql, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound()
	}
	return d, err
}

func (d *stored) expired(now time.Time) bool { return d.FinishedAt == nil && !now.Before(d.ExpiresAt) }

func (d *stored) role(userID int64) string {
	switch {
	case d.ChallengerID == userID:
		return "challenger"
	case d.OpponentID != nil && *d.OpponentID == userID:
		return "challenged"
	}
	return ""
}

func answers(turns []Turn) []Answer {
	out := make([]Answer, len(turns))
	for i, t := range turns {
		out[i] = Answer{Mark: t.Mark, Points: t.Points, Pick: t.Pick}
	}
	return out
}

// view is the duel as userID sees it. They must be one of its players.
// needsUpdate reports whether an older app can't play this duel: it has a picture question, or one whose id
// that app's own bank doesn't have (see question.PickIDs).
func needsUpdate(ctx context.Context, q db.Querier, ids []string) (bool, error) {
	if client.AnyCategory(ctx) {
		return false, nil
	}
	var playable int
	err := q.QueryRow(ctx, `SELECT count(*) FROM questions q WHERE q.id = ANY($1)`+client.OwnBank(ctx), ids).Scan(&playable)
	return playable < len(ids), err
}

func (s *Service) view(ctx context.Context, q db.Querier, d *stored, userID int64) (*Duel, error) {
	if old, err := needsUpdate(ctx, q, d.Questions); err != nil {
		return nil, err
	} else if old {
		return nil, client.ErrUpdate()
	}
	role := d.role(userID)
	v := &Duel{
		ID: strconv.FormatInt(d.ID, 10), Questions: d.Questions, Category: client.Category(ctx, d.Category), Level: d.Level, Role: role,
		CreatedAt: d.CreatedAt.UnixMilli(), UpdatedAt: d.UpdatedAt.UnixMilli(), ExpiresAt: d.ExpiresAt.UnixMilli(),
	}
	mineTurns, theirTurns, minePlayed := d.CAnswers, d.OAnswers, d.CPlayed != nil
	other := d.OpponentID
	if role == "challenged" {
		mineTurns, theirTurns, minePlayed = d.OAnswers, d.CAnswers, d.OPlayed != nil
		other = &d.ChallengerID
	}
	theirPlayed := (role == "challenger" && d.OPlayed != nil) || (role == "challenged" && d.CPlayed != nil)

	switch {
	case d.FinishedAt != nil:
		v.Status = StatusFinished
	case d.expired(s.now()):
		v.Status = StatusExpired
	case !minePlayed:
		v.Status = StatusYourTurn
	default:
		v.Status = StatusWaiting
	}
	if minePlayed {
		v.Mine = answers(mineTurns)
		if theirPlayed { // hidden until the caller has played, or the network would give the answers away
			v.Theirs = answers(theirTurns)
		}
	}

	v.Opponent = Opponent{Kind: "open"}
	if other != nil {
		var name string
		var friends bool
		if err := q.QueryRow(ctx, `SELECT u.display_name, EXISTS (SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = u.id)
			FROM users u WHERE u.id = $2`, userID, *other).Scan(&name, &friends); err != nil {
			return nil, err
		}
		v.Opponent = Opponent{Kind: "player", Name: name}
		if friends {
			code, err := referral.EnsureCode(ctx, q, *other)
			if err != nil {
				return nil, err
			}
			v.Opponent = Opponent{Kind: "friend", ID: code, Name: name}
		}
	}

	if err := q.QueryRow(ctx, `SELECT coalesce((SELECT coins FROM duel_claims WHERE duel_id = $1 AND user_id = $2), 0),
		EXISTS (SELECT 1 FROM duel_claims WHERE duel_id = $1 AND user_id = $2)`, d.ID, userID).Scan(&v.Coins, &v.Claimed); err != nil {
		return nil, err
	}
	if d.Open && d.OpponentID == nil && role == "challenger" && d.Invite != nil {
		v.Share = &Share{Kind: "challenge", Code: *d.Invite}
	}
	return v, nil
}

func (s *Service) record(ctx context.Context, q db.Querier, duelID int64, action string, actor *int64, note string, data any) error {
	if data == nil {
		data = map[string]any{}
	}
	b, _ := json.Marshal(data)
	_, err := q.Exec(ctx, `INSERT INTO duel_events (duel_id, action, actor_id, note, data, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		duelID, action, actor, note, b, s.now())
	return err
}

func newInvite() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(b), nil
}

// --- Player: list, create, join --------------------------------------------------------------

// List is the caller's duels, newest activity first. Expired and cancelled duels are left out.
func (s *Service) List(ctx context.Context, userID int64) ([]Duel, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+storedCols+` FROM duels
		WHERE (challenger_id = $1 OR opponent_id = $1) AND voided_at IS NULL AND (finished_at IS NOT NULL OR expires_at > $2)
		ORDER BY updated_at DESC, id DESC LIMIT $3`, userID, s.now(), listMax)
	if err != nil {
		return nil, err
	}
	var all []*stored
	for rows.Next() {
		d, err := scanStored(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		all = append(all, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]Duel, 0, len(all))
	for _, d := range all {
		// Left off an older app's list, so one new duel doesn't take the whole list away.
		if old, err := needsUpdate(ctx, s.pool, d.Questions); err != nil {
			return nil, err
		} else if old {
			continue
		}
		v, err := s.view(ctx, s.pool, d, userID)
		if err != nil {
			return nil, err
		}
		out = append(out, *v)
	}
	return out, nil
}

type CreateInput struct {
	Category string `json:"category"`
	Level    string `json:"level"`
	Opponent struct {
		FriendID string `json:"friendId"`
		Open     bool   `json:"open"`
	} `json:"opponent"`
}

// Create starts a duel against a friend or an open challenge. The server picks the questions.
func (s *Service) Create(ctx context.Context, userID int64, in CreateInput) (*Duel, error) {
	friendCode := strings.ToLower(strings.TrimSpace(in.Opponent.FriendID))
	if (friendCode == "") == !in.Opponent.Open { // neither, or both
		return nil, httpx.BadRequest("opponent_invalid", "challenge one friend, or make an open challenge")
	}
	category, level := strings.TrimSpace(in.Category), strings.TrimSpace(in.Level)
	if category == "" {
		category = "mixed"
	}
	if level == "" {
		level = "mixed"
	}
	ids, err := s.questions.PickIDs(ctx, category, level, Questions)
	if err != nil {
		return nil, err
	}
	if len(ids) < Questions {
		return nil, conflict("not_enough_questions", "there aren't enough questions for that choice yet")
	}

	var out *Duel
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		now := s.now()
		var opponent *int64
		if friendCode != "" {
			id, ok, err := referral.OwnerOf(ctx, tx, friendCode)
			if err != nil {
				return err
			}
			var friends bool
			if ok {
				if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2)`, userID, id).Scan(&friends); err != nil {
					return err
				}
			}
			if !ok || !friends {
				return httpx.NewError(http.StatusNotFound, "unknown_friend", "that player isn't one of your friends")
			}
			opponent = &id
		}
		var active int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM duels WHERE challenger_id = $1 AND voided_at IS NULL AND finished_at IS NULL AND expires_at > $2`,
			userID, now).Scan(&active); err != nil {
			return err
		}
		if active >= MaxActive {
			return conflict("duel_limit", fmt.Sprintf("you can have up to %d duels going at once", MaxActive))
		}
		var invite *string
		if opponent == nil {
			c, err := newInvite()
			if err != nil {
				return err
			}
			invite = &c
		}
		qs, _ := json.Marshal(ids)
		var id int64
		for range 5 { // a clash on the random invite is possible in principle; try again
			err := tx.QueryRow(ctx, `INSERT INTO duels (invite, challenger_id, opponent_id, open, category, level, questions, created_at, updated_at, expires_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9) ON CONFLICT (invite) DO NOTHING RETURNING id`,
				invite, userID, opponent, opponent == nil, category, level, qs, now, now.Add(ExpiresAfter)).Scan(&id)
			if err == nil {
				break
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			c, err := newInvite()
			if err != nil {
				return err
			}
			invite = &c
		}
		if id == 0 {
			return errors.New("could not make an invite")
		}
		if err := s.record(ctx, tx, id, actCreated, &userID, "", map[string]any{"category": category, "level": level, "open": opponent == nil}); err != nil {
			return err
		}
		d, err := load(ctx, tx, id, false)
		if err != nil {
			return err
		}
		out, err = s.view(ctx, tx, d, userID)
		return err
	})
	return out, err
}

// Join accepts an open challenge from its invite. The first to accept takes it.
func (s *Service) Join(ctx context.Context, userID int64, invite string) (*Duel, error) {
	invite = strings.ToLower(strings.TrimSpace(invite))
	if !inviteRE.MatchString(invite) {
		return nil, httpx.BadRequest("bad_invite", "that isn't a duel invite")
	}
	var out *Duel
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var id int64
		if err := tx.QueryRow(ctx, `SELECT id FROM duels WHERE invite = $1 AND voided_at IS NULL`, invite).Scan(&id); errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		} else if err != nil {
			return err
		}
		d, err := load(ctx, tx, id, true)
		if err != nil {
			return err
		}
		switch {
		case d.ChallengerID == userID:
			return conflict("own", "that is your own challenge")
		case d.OpponentID != nil && *d.OpponentID == userID:
			return conflict("already", "you have already accepted this challenge")
		case d.OpponentID != nil:
			return conflict("taken", "someone else has already accepted this challenge")
		case d.expired(s.now()):
			return expiredErr()
		}
		if _, err := tx.Exec(ctx, `UPDATE duels SET opponent_id = $2, updated_at = $3 WHERE id = $1`, id, userID, s.now()); err != nil {
			return err
		}
		if err := s.record(ctx, tx, id, actJoined, &userID, "", nil); err != nil {
			return err
		}
		d, err = load(ctx, tx, id, false)
		if err != nil {
			return err
		}
		out, err = s.view(ctx, tx, d, userID)
		return err
	})
	return out, err
}

// QuestionsOf is the content of a duel's questions, in play order, for one of its players. It is apart from the
// list because the app reloads that every few seconds.
func (s *Service) QuestionsOf(ctx context.Context, userID, id int64) ([]question.PlayQuestion, error) {
	d, err := load(ctx, s.pool, id, false)
	if err != nil {
		return nil, err
	}
	if d.role(userID) == "" || d.VoidedAt != nil {
		return nil, notFound()
	}
	if old, err := needsUpdate(ctx, s.pool, d.Questions); err != nil {
		return nil, err
	} else if old {
		return nil, client.ErrUpdate()
	}
	return s.questions.Contents(ctx, d.Questions)
}

// --- Player: turn and claim ------------------------------------------------------------------

type TurnAnswer struct {
	Pick *int `json:"pick"`
	Ms   int  `json:"ms"`
}

func badTurn(msg string) error { return httpx.BadRequest("bad_turn", msg) }

// Turn plays the caller's one turn. The server scores it; a turn answers all five questions.
func (s *Service) Turn(ctx context.Context, userID, id int64, in []TurnAnswer) (*Duel, error) {
	if len(in) != Questions {
		return nil, badTurn(fmt.Sprintf("a turn answers all %d questions", Questions))
	}
	turns := make([]Turn, len(in))
	total := 0
	for i, a := range in {
		if a.Pick != nil && (*a.Pick < 0 || *a.Pick > 3) {
			return nil, badTurn("a pick is 0 to 3, or null for a timeout")
		}
		if a.Ms < 0 || a.Ms > maxTurnMs {
			return nil, badTurn("ms is how long the answer took, in milliseconds")
		}
		mark, pts := Points(a.Pick, a.Ms)
		turns[i] = Turn{Pick: a.Pick, Ms: a.Ms, Mark: mark, Points: pts}
		total += pts
	}
	raw, _ := json.Marshal(turns)

	var out *Duel
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		d, err := load(ctx, tx, id, true)
		if err != nil {
			return err
		}
		role := d.role(userID)
		if role == "" {
			return notFound()
		}
		switch {
		case d.VoidedAt != nil:
			return voidedErr()
		case d.expired(s.now()):
			return expiredErr()
		case (role == "challenger" && d.CPlayed != nil) || (role == "challenged" && d.OPlayed != nil):
			return conflict("already_played", "you have already played this duel")
		}
		now := s.now()
		col := "challenger"
		other := d.OPlayed
		if role == "challenged" {
			col, other = "opponent", d.CPlayed
		}
		var finished *time.Time
		if other != nil {
			finished = &now
		}
		if _, err := tx.Exec(ctx, fmt.Sprintf(`UPDATE duels SET %[1]s_played = $2, %[1]s_score = $3, %[1]s_answers = $4,
			updated_at = $2, finished_at = coalesce(finished_at, $5) WHERE id = $1`, col), id, now, total, raw, finished); err != nil {
			return err
		}
		if err := s.record(ctx, tx, id, actPlayed, &userID, "", map[string]any{"score": total, "finished": finished != nil}); err != nil {
			return err
		}
		d, err = load(ctx, tx, id, false)
		if err != nil {
			return err
		}
		out, err = s.view(ctx, tx, d, userID)
		return err
	})
	return out, err
}

// Claim pays the caller what the duel is worth to them, once.
func (s *Service) Claim(ctx context.Context, userID, id int64) (*Duel, error) {
	var out *Duel
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		d, err := load(ctx, tx, id, true)
		if err != nil {
			return err
		}
		role := d.role(userID)
		if role == "" {
			return notFound()
		}
		if d.VoidedAt != nil {
			return voidedErr()
		}
		if d.FinishedAt == nil {
			return conflict("not_finished", "both players have to play first")
		}
		mine, theirs := *d.CScore, *d.OScore
		if role == "challenged" {
			mine, theirs = theirs, mine
		}
		coins := Coins(mine, theirs)
		tag, err := tx.Exec(ctx, `INSERT INTO duel_claims (duel_id, user_id, coins, claimed_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
			id, userID, coins, s.now())
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 1 { // first claim; a repeat just returns the duel as it is
			w, err := s.wallet.Lock(ctx, tx, userID)
			if err != nil {
				return err
			}
			ok, err := wallet.Record(ctx, tx, userID, kindCoins, coins, 0, "duel:"+strconv.FormatInt(id, 10), fmt.Sprintf("duel:%d:%d", id, userID))
			if err != nil {
				return err
			}
			if ok {
				w.Coins += coins
			}
			if err := w.Save(ctx, tx); err != nil {
				return err
			}
			if err := s.record(ctx, tx, id, actClaimed, &userID, "", map[string]any{"coins": coins}); err != nil {
				return err
			}
		}
		out, err = s.view(ctx, tx, d, userID)
		return err
	})
	return out, err
}

// --- Staff -----------------------------------------------------------------------------------

func gone() error { return httpx.NewError(http.StatusNotFound, "duel_not_found", "duel not found") }

const adminStatusSQL = `CASE WHEN d.voided_at IS NOT NULL THEN 'voided' WHEN d.finished_at IS NOT NULL THEN 'finished'
	WHEN d.expires_at <= $1 THEN 'expired' WHEN d.open AND d.opponent_id IS NULL THEN 'open' ELSE 'waiting' END`

const adminSelect = `SELECT d.id, d.category, d.level, ` + adminStatusSQL + `, d.challenger_id, NULLIF(c.display_name, ''), d.opponent_id,
		NULLIF(o.display_name, ''), d.challenger_score, d.opponent_score,
		CASE WHEN d.finished_at IS NULL OR d.challenger_score = d.opponent_score THEN NULL
			WHEN d.challenger_score > d.opponent_score THEN d.challenger_id ELSE d.opponent_id END,
		d.created_at, d.finished_at
	FROM duels d JOIN users c ON c.id = d.challenger_id LEFT JOIN users o ON o.id = d.opponent_id`

func scanAdmin(row pgx.Row) (AdminDuel, error) {
	var a AdminDuel
	var id int64
	err := row.Scan(&id, &a.Category, &a.Level, &a.Status, &a.ChallengerID, &a.ChallengerName, &a.OpponentID, &a.OpponentName,
		&a.ChallengerScore, &a.OpponentScore, &a.WinnerID, &a.CreatedAt, &a.FinishedAt)
	a.ID = strconv.FormatInt(id, 10)
	return a, err
}

type ListQuery struct {
	Status string
	Q      string
	Page   int
}

func (s *Service) AdminList(ctx context.Context, in ListQuery) (*AdminList, error) {
	args := []any{s.now()}
	where := []string{"TRUE"}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, strings.ReplaceAll(cond, "?", "$"+strconv.Itoa(len(args))))
	}
	if in.Status != "" {
		add("x.status = ?", in.Status)
	}
	if q := strings.TrimSpace(in.Q); q != "" {
		if n, err := strconv.ParseInt(q, 10, 64); err == nil {
			add("(x.challenger_id = ? OR x.opponent_id = ?)", n)
		} else {
			add("(position(lower(?) in lower(coalesce(x.challenger_name, ''))) > 0 OR position(lower(?) in lower(coalesce(x.opponent_name, ''))) > 0)", q)
		}
	}
	page := max(in.Page, 1)
	// The status and names are worked out in a subquery so they can be filtered on.
	inner := `SELECT d.id, d.created_at, d.challenger_id, d.opponent_id, c.display_name AS challenger_name, o.display_name AS opponent_name,
			` + adminStatusSQL + ` AS status
		FROM duels d JOIN users c ON c.id = d.challenger_id LEFT JOIN users o ON o.id = d.opponent_id`
	cond := strings.Join(where, " AND ")

	out := &AdminList{Duels: []AdminDuel{}, Page: page}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM (`+inner+`) x WHERE `+cond, args...).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, adminSelect+` WHERE d.id IN (SELECT x.id FROM (`+inner+`) x WHERE `+cond+`) ORDER BY d.created_at DESC, d.id DESC LIMIT `+
		strconv.Itoa(httpx.PageSize)+` OFFSET `+strconv.Itoa((page-1)*httpx.PageSize), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		a, err := scanAdmin(rows)
		if err != nil {
			return nil, err
		}
		out.Duels = append(out.Duels, a)
	}
	return out, rows.Err()
}

func adminAnswers(turns []Turn) []AdminAnswer {
	if turns == nil {
		return nil
	}
	out := make([]AdminAnswer, len(turns))
	for i, t := range turns {
		out[i] = AdminAnswer{Mark: t.Mark, Points: t.Points}
	}
	return out
}

func (s *Service) adminDetail(ctx context.Context, q db.Querier, id int64) (*AdminDetail, error) {
	a, err := scanAdmin(q.QueryRow(ctx, adminSelect+` WHERE d.id = $2`, s.now(), id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, gone()
	}
	if err != nil {
		return nil, err
	}
	d, err := load(ctx, q, id, false)
	if err != nil {
		return nil, err
	}
	out := &AdminDetail{Duel: a, Questions: d.Questions, ChallengerAnswers: adminAnswers(d.CAnswers), OpponentAnswers: adminAnswers(d.OAnswers)}
	if d.VoidedAt != nil {
		out.VoidNote = &d.VoidNote
	}
	return out, nil
}

func (s *Service) AdminGet(ctx context.Context, id int64) (*AdminDetail, error) {
	return s.adminDetail(ctx, s.pool, id)
}

// Void cancels a duel and takes back the coins it paid, as far as the players still have them. Admin only.
func (s *Service) Void(ctx context.Context, actor auth.Principal, id int64, note string) (*AdminDetail, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can void a duel")
	}
	note = strings.TrimSpace(note)
	if note == "" || len([]rune(note)) > maxNote {
		return nil, httpx.BadRequest("note_invalid", fmt.Sprintf("write a note of 1 to %d characters", maxNote))
	}
	var out *AdminDetail
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var voided *time.Time
		if err := tx.QueryRow(ctx, `SELECT voided_at FROM duels WHERE id = $1 FOR UPDATE`, id).Scan(&voided); errors.Is(err, pgx.ErrNoRows) {
			return gone()
		} else if err != nil {
			return err
		}
		if voided != nil {
			return conflict("duel_voided", "this duel is already cancelled")
		}
		rows, err := tx.Query(ctx, `SELECT user_id, coins FROM duel_claims WHERE duel_id = $1 ORDER BY user_id`, id)
		if err != nil {
			return err
		}
		type claim struct {
			user  int64
			coins int
		}
		var claims []claim
		for rows.Next() {
			var c claim
			if err := rows.Scan(&c.user, &c.coins); err != nil {
				rows.Close()
				return err
			}
			claims = append(claims, c)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		taken := map[string]int{}
		for _, c := range claims {
			w, err := s.wallet.Lock(ctx, tx, c.user)
			if err != nil {
				return err
			}
			back := min(c.coins, w.Coins) // coins can't go below zero
			if back > 0 {
				ok, err := wallet.Record(ctx, tx, c.user, kindVoid, -back, 0, "duel:"+strconv.FormatInt(id, 10), fmt.Sprintf("duel-void:%d:%d", id, c.user))
				if err != nil {
					return err
				}
				if ok {
					w.Coins -= back
				}
			}
			if err := w.Save(ctx, tx); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE duel_claims SET taken_back = $3 WHERE duel_id = $1 AND user_id = $2`, id, c.user, back); err != nil {
				return err
			}
			taken[strconv.FormatInt(c.user, 10)] = back
		}
		if _, err := tx.Exec(ctx, `UPDATE duels SET voided_at = $2, void_note = $3, voided_by = $4, updated_at = $2 WHERE id = $1`,
			id, s.now(), note, actor.UserID); err != nil {
			return err
		}
		if err := s.record(ctx, tx, id, actVoided, &actor.UserID, note, map[string]any{"takenBack": taken}); err != nil {
			return err
		}
		out, err = s.adminDetail(ctx, tx, id)
		return err
	})
	return out, err
}
