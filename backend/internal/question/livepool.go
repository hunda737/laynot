package question

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// Live pools are named sets of questions for Live Rooms. A question in any pool is reserved for rooms.

// notPooled is true for a questions row aliased q that no live pool holds.
const notPooled = `NOT EXISTS (SELECT 1 FROM live_pool_questions lp WHERE lp.question_id = q.id)`

// advisory lock that serialises changes to which pool is active.
const livePoolLock = 7301958

const maxPoolName = 60

type levelCount struct {
	Level string
	N     int
}

// liveRamp is how many questions of each level a room's game has, easy to hard: 2, 3 and 2 of 7. It is
// scaleRamp in the app.
func liveRamp(total int) []levelCount {
	side := int(math.Round(float64(total) * 0.3))
	return []levelCount{{"easy", side}, {"medium", total - 2*side}, {"hard", side}}
}

// LiveTopic is what a room plays. The zero value means the active pool, or general questions when none is.
type LiveTopic struct {
	PoolID   int64  `json:"poolId,omitempty"`
	Category string `json:"category,omitempty"`
}

// LevelCounts is how many usable questions of each level there are.
type LevelCounts struct {
	Easy   int `json:"easy"`
	Medium int `json:"medium"`
	Hard   int `json:"hard"`
}

type LivePool struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Active bool   `json:"active"`
	// Questions counts everything in the pool; Usable only what a room can play now.
	Questions int         `json:"questions"`
	Usable    int         `json:"usable"`
	Levels    LevelCounts `json:"levels"`
	// Paused would be usable if their category weren't hidden.
	Paused int `json:"paused"`
}

// PoolRef names a pool a question is in.
type PoolRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

var errNoPool = httpx.NotFound("pool not found")

// liveUsable is the condition for "a room may play this pooled question" on a questions row aliased q.
func liveUsable(now string) string { return liveReady(now) + ` AND ` + NotHidden }

// liveReady is liveUsable whether or not the question's category is hidden.
func liveReady(now string) string {
	return `q.status = 'published' AND NOT q.daily_eligible AND (q.expires_at IS NULL OR q.expires_at > ` + now + `)`
}

func (s *Service) queryPools(ctx context.Context, q db.Querier, id int64) ([]LivePool, error) {
	usable := liveUsable("$1")
	rows, err := q.Query(ctx, `SELECT p.id, p.name, p.active, count(q.id),
			count(q.id) FILTER (WHERE `+usable+` AND `+LevelSQL+` = 'easy'),
			count(q.id) FILTER (WHERE `+usable+` AND `+LevelSQL+` = 'medium'),
			count(q.id) FILTER (WHERE `+usable+` AND `+LevelSQL+` = 'hard'),
			count(q.id) FILTER (WHERE `+liveReady("$1")+` AND NOT `+NotHidden+`)
		FROM live_pools p
		LEFT JOIN live_pool_questions m ON m.pool_id = p.id
		LEFT JOIN questions q ON q.id = m.question_id
		WHERE $2 = 0 OR p.id = $2
		GROUP BY p.id ORDER BY p.active DESC, lower(p.name)`, s.now(), id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LivePool{}
	for rows.Next() {
		var p LivePool
		if err := rows.Scan(&p.ID, &p.Name, &p.Active, &p.Questions, &p.Levels.Easy, &p.Levels.Medium, &p.Levels.Hard, &p.Paused); err != nil {
			return nil, err
		}
		p.Usable = p.Levels.Easy + p.Levels.Medium + p.Levels.Hard
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Service) Pools(ctx context.Context) ([]LivePool, error) { return s.queryPools(ctx, s.pool, 0) }

func (s *Service) Pool(ctx context.Context, id int64) (*LivePool, error) {
	if id < 1 {
		return nil, errNoPool
	}
	list, err := s.queryPools(ctx, s.pool, id)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, errNoPool
	}
	return &list[0], nil
}

func poolName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > maxPoolName {
		return "", httpx.BadRequest("name_invalid", fmt.Sprintf("a pool needs a name of 1 to %d characters", maxPoolName))
	}
	return name, nil
}

func nameTaken(err error) error {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" {
		return httpx.Conflict("name_taken", "another pool already has that name")
	}
	return err
}

func (s *Service) CreatePool(ctx context.Context, actor auth.Principal, name string) (*LivePool, error) {
	name, err := poolName(name)
	if err != nil {
		return nil, err
	}
	var id int64
	err = s.pool.QueryRow(ctx, `INSERT INTO live_pools (name, created_by, created_at, updated_by, updated_at)
		VALUES ($1, $2, $3, $2, $3) RETURNING id`, name, actor.UserID, s.now()).Scan(&id)
	if err != nil {
		return nil, nameTaken(err)
	}
	return s.Pool(ctx, id)
}

func (s *Service) RenamePool(ctx context.Context, actor auth.Principal, id int64, name string) (*LivePool, error) {
	name, err := poolName(name)
	if err != nil {
		return nil, err
	}
	tag, err := s.pool.Exec(ctx, `UPDATE live_pools SET name = $2, updated_by = $3, updated_at = $4 WHERE id = $1`,
		id, name, actor.UserID, s.now())
	if err != nil {
		return nil, nameTaken(err)
	}
	if tag.RowsAffected() == 0 {
		return nil, errNoPool
	}
	return s.Pool(ctx, id)
}

// lockPool reads a pool's active flag and holds its row until the transaction ends.
func lockPool(ctx context.Context, tx pgx.Tx, id int64) (active bool, err error) {
	err = tx.QueryRow(ctx, `SELECT active FROM live_pools WHERE id = $1 FOR UPDATE`, id).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, errNoPool
	}
	return active, err
}

// DeletePool removes a pool and releases its questions. The active pool can't be deleted.
func (s *Service) DeletePool(ctx context.Context, id int64) error {
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		active, err := lockPool(ctx, tx, id)
		if err != nil {
			return err
		}
		if active {
			return httpx.Conflict("pool_active", "deactivate the pool before deleting it")
		}
		_, err = tx.Exec(ctx, `DELETE FROM live_pools WHERE id = $1`, id)
		return err
	})
}

// SetPoolActive makes a pool the one new rooms use, or stops using it.
func (s *Service) SetPoolActive(ctx context.Context, actor auth.Principal, id int64, active bool) (*LivePool, error) {
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, livePoolLock); err != nil {
			return err
		}
		if _, err := lockPool(ctx, tx, id); err != nil {
			return err
		}
		if active {
			if _, err := tx.Exec(ctx, `UPDATE live_pools SET active = false, updated_by = $2, updated_at = $3
				WHERE active AND id <> $1`, id, actor.UserID, s.now()); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE live_pools SET active = $2, updated_by = $3, updated_at = $4 WHERE id = $1`,
			id, active, actor.UserID, s.now())
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.Pool(ctx, id)
}

// HiddenCategory is a category that adding questions to a pool takes out of Topic Play.
type HiddenCategory struct {
	ID       string    `json:"id"`
	Name     Localized `json:"name"`
	Servable int       `json:"servable"`
}

type PoolChange struct {
	Done   []string         `json:"done"`
	Failed []BulkFailure    `json:"failed"`
	Hides  []HiddenCategory `json:"hides"`
}

func checkIDs(ids []string) ([]string, error) {
	if len(ids) == 0 || len(ids) > maxBulk {
		return nil, httpx.BadRequest("bad_ids", fmt.Sprintf("choose between 1 and %d questions", maxBulk))
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out, nil
}

// servableByCategory counts what Topic Play can serve in each category.
func (s *Service) servableByCategory(ctx context.Context, q db.Querier) (map[string]HiddenCategory, error) {
	rows, err := q.Query(ctx, `SELECT c.id, c.name, count(DISTINCT coalesce(q.group_id, q.id))
		FROM categories c LEFT JOIN questions q ON q.category_id = c.id AND `+ServableSQL("$1", "$2", "$3")+`
		GROUP BY c.id, c.name`, s.now(), s.Today(), ReleaseDays)
	if err != nil {
		return nil, err
	}
	out := map[string]HiddenCategory{}
	var c HiddenCategory
	_, err = pgx.ForEachRow(rows, []any{&c.ID, &c.Name, &c.Servable}, func() error { out[c.ID] = c; return nil })
	return out, err
}

var errDryRun = errors.New("dry run")

// AddToPool reserves questions for a pool. Ones that can't be added are reported and don't hold back the
// rest. A dry run does the same work and then undoes it, so staff can see what would happen.
func (s *Service) AddToPool(ctx context.Context, actor auth.Principal, poolID int64, ids []string, dryRun bool) (*PoolChange, error) {
	ids, err := checkIDs(ids)
	if err != nil {
		return nil, err
	}
	var out *PoolChange
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		out = &PoolChange{Done: []string{}, Failed: []BulkFailure{}, Hides: []HiddenCategory{}}
		// Held so that nobody can put one of these in a Daily Challenge while we are checking it isn't in one.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, scheduleLock); err != nil {
			return err
		}
		if _, err := lockPool(ctx, tx, poolID); err != nil {
			return err
		}
		before, err := s.servableByCategory(ctx, tx)
		if err != nil {
			return err
		}
		for _, id := range ids {
			failure, err := s.addOne(ctx, tx, actor, poolID, id)
			if err != nil {
				return err
			}
			if failure != nil {
				out.Failed = append(out.Failed, *failure)
			} else {
				out.Done = append(out.Done, id)
			}
		}
		after, err := s.servableByCategory(ctx, tx)
		if err != nil {
			return err
		}
		for id, c := range after {
			if before[id].Servable >= MinPlayable && c.Servable < MinPlayable {
				out.Hides = append(out.Hides, c)
			}
		}
		slices.SortFunc(out.Hides, func(a, b HiddenCategory) int { return strings.Compare(a.ID, b.ID) })
		if dryRun {
			return errDryRun
		}
		return nil
	})
	if err != nil && !errors.Is(err, errDryRun) {
		return nil, err
	}
	return out, nil
}

func (s *Service) addOne(ctx context.Context, tx pgx.Tx, actor auth.Principal, poolID int64, id string) (*BulkFailure, error) {
	var status string
	var daily, expired, scheduled bool
	// The row lock keeps an edit from reserving the question for the Daily Challenge at the same time.
	err := tx.QueryRow(ctx, `SELECT q.status, q.daily_eligible, coalesce(q.expires_at <= $2, false),
			EXISTS (SELECT 1 FROM daily_sets d WHERE d.day >= $3::text::date
				AND d.items @> jsonb_build_array(jsonb_build_object('questionId', q.id)))
		FROM questions q WHERE q.id = $1 FOR UPDATE`, id, s.now(), s.Today()).Scan(&status, &daily, &expired, &scheduled)
	fail := func(code, msg string) (*BulkFailure, error) { return &BulkFailure{id, code, msg}, nil }
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return fail("not_found", "question not found")
	case err != nil:
		return nil, err
	case status == StatusRetired:
		return fail("retired", "this question is retired; reopen it first")
	case expired:
		return fail("expired", "this question has expired")
	case daily:
		return fail("daily", "it is reserved for the Daily Challenge")
	case scheduled:
		return fail("scheduled", "it is in an upcoming Daily Challenge")
	}
	return nil, s.putInPool(ctx, tx, actor, poolID, id)
}

func (s *Service) putInPool(ctx context.Context, tx pgx.Tx, actor auth.Principal, poolID int64, id string) error {
	_, err := tx.Exec(ctx, `INSERT INTO live_pool_questions (pool_id, question_id, added_by, added_at)
		VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, poolID, id, actor.UserID, s.now())
	return err
}

// errPoolDaily refuses a new question that asks for both reserves.
var errPoolDaily = httpx.BadRequest("daily_in_pool", "a question is for a live pool or for the Daily Challenge, not both")

// RemoveFromPool releases questions from a pool. One that wasn't in it counts as done.
func (s *Service) RemoveFromPool(ctx context.Context, poolID int64, ids []string) (*PoolChange, error) {
	ids, err := checkIDs(ids)
	if err != nil {
		return nil, err
	}
	if _, err := s.Pool(ctx, poolID); err != nil {
		return nil, err
	}
	if _, err := s.pool.Exec(ctx, `DELETE FROM live_pool_questions WHERE pool_id = $1 AND question_id = ANY($2)`, poolID, ids); err != nil {
		return nil, err
	}
	return &PoolChange{Done: ids, Failed: []BulkFailure{}, Hides: []HiddenCategory{}}, nil
}

// PooledIDs is every question the bot must leave out of /quiz: those reserved by a pool, and those in a hidden
// category.
func (s *Service) PooledIDs(ctx context.Context) ([]string, error) {
	rows, err := s.pool.Query(ctx, `SELECT question_id FROM live_pool_questions
		UNION SELECT q.id FROM questions q JOIN categories c ON c.id = q.category_id WHERE c.hidden ORDER BY 1`)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if ids == nil {
		ids = []string{}
	}
	return ids, err
}

// poolsOf is the pools each of these questions is in.
func poolsOf(ctx context.Context, q db.Querier, ids []string) (map[string][]PoolRef, error) {
	rows, err := q.Query(ctx, `SELECT m.question_id, p.id, p.name FROM live_pool_questions m
		JOIN live_pools p ON p.id = m.pool_id WHERE m.question_id = ANY($1) ORDER BY lower(p.name)`, ids)
	if err != nil {
		return nil, err
	}
	out := map[string][]PoolRef{}
	var id string
	var ref PoolRef
	_, err = pgx.ForEachRow(rows, []any{&id, &ref.ID, &ref.Name}, func() error { out[id] = append(out[id], ref); return nil })
	return out, err
}

// --- Picking a room's questions --------------------------------------------------------------

type liveCand struct{ id, key, level string }

// ErrNotEnough means there aren't enough questions for a room's game.
var ErrNotEnough = httpx.Conflict("not_enough_questions", "there aren't enough questions for a room yet")

var errTopic = httpx.BadRequest("topic_invalid", "that topic doesn't exist")

func (s *Service) liveCands(ctx context.Context, sql string, args ...any) ([]liveCand, error) {
	rows, err := s.pool.Query(ctx, `SELECT q.id, coalesce(q.group_id, q.id), `+LevelSQL+` FROM questions q
		WHERE `+sql+` ORDER BY random()`, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (liveCand, error) {
		var c liveCand
		err := row.Scan(&c.id, &c.key, &c.level)
		return c, err
	})
}

// general is what Topic Play may serve, for one category or all of them.
func (s *Service) general(ctx context.Context, category string) ([]liveCand, error) {
	return s.liveCands(ctx, ServableSQL("$1", "$2", "$3")+client.NoPictures(ctx)+` AND ($4 = '' OR q.category_id = $4)`,
		s.now(), s.Today(), ReleaseDays, category)
}

func (s *Service) topicCands(ctx context.Context, topic LiveTopic) ([]liveCand, error) {
	switch {
	case topic.PoolID != 0 && topic.Category != "":
		return nil, errTopic
	case topic.Category != "":
		if _, open, err := categoryOpen(ctx, s.pool, topic.Category); err != nil {
			return nil, err
		} else if !open {
			return nil, errTopic
		}
		return s.general(ctx, topic.Category)
	}
	id := topic.PoolID
	if id == 0 {
		err := s.pool.QueryRow(ctx, `SELECT id FROM live_pools WHERE active`).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
	} else {
		var exists bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM live_pools WHERE id = $1)`, id).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return nil, errTopic
		}
	}
	return s.liveCands(ctx, liveUsable("$1")+` AND EXISTS (SELECT 1 FROM live_pool_questions m
		WHERE m.pool_id = $2 AND m.question_id = q.id)`, s.now(), id)
}

// pickLive takes total questions: the ramp from the topic, then any level from the topic, then general
// questions for the levels still missing, then anything general. It never takes a question (or a near
// duplicate of one) twice, and returns them easy to hard.
func pickLive(topic, general []liveCand, total int) []string {
	ramp := liveRamp(total)
	var chosen []liveCand
	used := map[string]bool{}
	have := map[string]int{}
	take := func(from []liveCand, level string, n int) {
		for _, c := range from {
			if n <= 0 || len(chosen) >= total {
				return
			}
			if used[c.key] || (level != "" && c.level != level) {
				continue
			}
			used[c.key], have[c.level] = true, have[c.level]+1
			chosen = append(chosen, c)
			n--
		}
	}
	for _, step := range ramp {
		take(topic, step.Level, step.N)
	}
	take(topic, "", total)
	for _, step := range ramp {
		take(general, step.Level, step.N-have[step.Level])
	}
	take(general, "", total)

	slices.SortStableFunc(chosen, func(a, b liveCand) int {
		return slices.Index(Difficulties, a.level) - slices.Index(Difficulties, b.level)
	})
	ids := make([]string, len(chosen))
	for i, c := range chosen {
		ids[i] = c.id
	}
	return ids
}

// LiveQuestions picks the total questions of one room game and returns their content, at the level served.
func (s *Service) LiveQuestions(ctx context.Context, topic LiveTopic, total int) ([]PlayQuestion, error) {
	own, err := s.topicCands(ctx, topic)
	if err != nil {
		return nil, err
	}
	general, err := s.general(ctx, "")
	if err != nil {
		return nil, err
	}
	ids := pickLive(own, general, total)
	if len(ids) < total {
		return nil, ErrNotEnough
	}
	byID, err := getQuestions(ctx, s.pool, ids)
	if err != nil {
		return nil, err
	}
	out := make([]PlayQuestion, 0, total)
	for _, id := range ids {
		q := byID[id]
		if q == nil {
			return nil, ErrNotEnough
		}
		p := q.Play()
		p.Difficulty = q.EffectiveLevel()
		out = append(out, p)
	}
	return out, nil
}
