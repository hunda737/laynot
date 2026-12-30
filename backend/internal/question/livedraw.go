package question

// Picking a room's questions. Every draw is saved, so a question comes back only once every other usable one in
// the room's pools has been played since.

import (
	"cmp"
	"context"
	"errors"
	"math/rand/v2"
	"slices"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// advisory lock that makes rooms draw their questions one after another.
const liveDrawLock = 7301959

// maxTopicPools is how many pools one room can combine.
const maxTopicPools = 20

// LiveTopic is what a room plays: pools, or a category. The zero value means the active pool, or general
// questions when none is. One pool is PoolID, which older apps know; several are PoolIDs.
type LiveTopic struct {
	PoolID   int64   `json:"poolId,omitempty"`
	PoolIDs  []int64 `json:"poolIds,omitempty"`
	Category string  `json:"category,omitempty"`
}

// Pools is every pool of the topic, once each.
func (t LiveTopic) Pools() []int64 {
	var out []int64
	if t.PoolID != 0 {
		out = append(out, t.PoolID)
	}
	for _, id := range t.PoolIDs {
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// Normal is the same topic with one pool in PoolID and several in PoolIDs.
func (t LiveTopic) Normal() LiveTopic {
	pools := t.Pools()
	t.PoolID, t.PoolIDs = 0, nil
	if len(pools) == 1 {
		t.PoolID = pools[0]
	} else {
		t.PoolIDs = pools
	}
	return t
}

func (t LiveTopic) Empty() bool { return t.Category == "" && len(t.Pools()) == 0 }

// ErrNotEnough means there aren't enough questions for a room's game.
var ErrNotEnough = httpx.Conflict("not_enough_questions", "there aren't enough questions for a room yet")

var errTopic = httpx.BadRequest("topic_invalid", "that topic doesn't exist")

// lastDraws is when each question, or any near duplicate of it, was last drawn for a room.
const lastDraws = `(SELECT coalesce(dq.group_id, dq.id) AS key, max(d.draw) AS last
	FROM live_question_draws d JOIN questions dq ON dq.id = d.question_id GROUP BY 1)`

type liveCand struct {
	id, key, level string
	last           int64   // the draw that last used it, 0 for never
	pools          []int64 // the room's pools that hold it, or a near duplicate of it
	batch          int64   // last, or 0 when every one of those pools was reset since
}

type poolMarks struct{ round, reset int64 }

func liveCands(ctx context.Context, q db.Querier, pools, where string, args ...any) ([]liveCand, error) {
	rows, err := q.Query(ctx, `SELECT q.id, coalesce(q.group_id, q.id), `+LevelSQL+`, coalesce(u.last, 0), `+pools+`
		FROM questions q LEFT JOIN `+lastDraws+` u ON u.key = coalesce(q.group_id, q.id)
		WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (liveCand, error) {
		var c liveCand
		err := row.Scan(&c.id, &c.key, &c.level, &c.last, &c.pools)
		c.batch = c.last
		return c, err
	})
}

// general is what Topic Play may serve, for one category or all of them.
func (s *Service) general(ctx context.Context, q db.Querier, category string) ([]liveCand, error) {
	return liveCands(ctx, q, `NULL::bigint[]`, ServableSQL("$1", "$2", "$3")+client.NoPictures(ctx)+` AND ($4 = '' OR q.category_id = $4)`,
		s.now(), s.Today(), ReleaseDays, category)
}

// poolCands is what a room may play from these pools together. An unknown pool is errTopic.
func (s *Service) poolCands(ctx context.Context, q db.Querier, pools []int64) ([]liveCand, map[int64]poolMarks, error) {
	if len(pools) > maxTopicPools {
		return nil, nil, errTopic
	}
	rows, err := q.Query(ctx, `SELECT id, round_draw, reset_draw FROM live_pools WHERE id = ANY($1)`, pools)
	if err != nil {
		return nil, nil, err
	}
	marks := map[int64]poolMarks{}
	var id int64
	var m poolMarks
	if _, err := pgx.ForEachRow(rows, []any{&id, &m.round, &m.reset}, func() error { marks[id] = m; return nil }); err != nil {
		return nil, nil, err
	}
	if len(marks) != len(pools) {
		return nil, nil, errTopic
	}
	const held = `(SELECT array_agg(m.pool_id) FROM live_pool_questions m WHERE m.question_id = q.id AND m.pool_id = ANY($2))`
	list, err := liveCands(ctx, q, held, liveUsable("$1")+` AND EXISTS (SELECT 1 FROM live_pool_questions m
		WHERE m.question_id = q.id AND m.pool_id = ANY($2))`, s.now(), pools)
	if err != nil {
		return nil, nil, err
	}
	// Near duplicates count as one question, so they share their pools.
	shared := map[string][]int64{}
	for _, c := range list {
		for _, p := range c.pools {
			if !slices.Contains(shared[c.key], p) {
				shared[c.key] = append(shared[c.key], p)
			}
		}
	}
	for i := range list {
		c := &list[i]
		c.pools = shared[c.key]
		if !slices.ContainsFunc(c.pools, func(p int64) bool { return c.last > marks[p].reset }) {
			c.batch = 0
		}
	}
	return list, marks, nil
}

func (s *Service) topicCands(ctx context.Context, q db.Querier, topic LiveTopic) ([]liveCand, map[int64]poolMarks, error) {
	pools := topic.Pools()
	switch {
	case len(pools) > 0 && topic.Category != "":
		return nil, nil, errTopic
	case topic.Category != "":
		if _, open, err := categoryOpen(ctx, q, topic.Category); err != nil {
			return nil, nil, err
		} else if !open {
			return nil, nil, errTopic
		}
		list, err := s.general(ctx, q, topic.Category)
		return list, nil, err
	case len(pools) == 0:
		var id int64
		err := q.QueryRow(ctx, `SELECT id FROM live_pools WHERE active`).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, nil
		}
		if err != nil {
			return nil, nil, err
		}
		pools = []int64{id}
	}
	return s.poolCands(ctx, q, pools)
}

// picker collects one game's questions. It never takes a question, or a near duplicate of one, twice.
type picker struct {
	total  int
	need   map[string]int // how many of each level the ramp still wants
	used   map[string]bool
	taken  map[int64]int // how many each pool has given
	chosen []liveCand
}

// takeAll takes from the questions unused the longest: a batch (never played, then the oldest draw, and so on) is
// emptied, whatever its levels, before the next is touched. Within a batch the pools take turns, and each gives
// the level the game still needs most.
func (p *picker) takeAll(from []liveCand) {
	from = slices.Clone(from)
	rand.Shuffle(len(from), func(i, j int) { from[i], from[j] = from[j], from[i] })
	slices.SortStableFunc(from, func(a, b liveCand) int {
		return cmp.Or(cmp.Compare(a.batch, b.batch), cmp.Compare(a.last, b.last)) // after a reset, still the oldest first
	})
	for len(from) > 0 && len(p.chosen) < p.total {
		end := slices.IndexFunc(from, func(c liveCand) bool { return c.batch != from[0].batch })
		if end < 0 {
			end = len(from)
		}
		for len(p.chosen) < p.total && p.takeOne(from[:end]) {
		}
		from = from[end:]
	}
}

func (p *picker) takeOne(batch []liveCand) bool {
	best, bestPool := -1, int64(0)
	for i, c := range batch {
		if p.used[c.key] {
			continue
		}
		pools := c.pools
		if len(pools) == 0 {
			pools = []int64{0}
		}
		for _, pool := range pools {
			if best >= 0 {
				if d := p.taken[pool] - p.taken[bestPool]; d > 0 || d == 0 && max(p.need[c.level], 0) <= max(p.need[batch[best].level], 0) {
					continue
				}
			}
			best, bestPool = i, pool
		}
	}
	if best < 0 {
		return false
	}
	c := batch[best]
	p.used[c.key] = true
	p.taken[bestPool]++
	p.need[c.level]--
	p.chosen = append(p.chosen, c)
	return true
}

// pickLive takes total questions from the topic, then general ones only when the topic has too few, and returns
// them easy to hard.
func pickLive(topic, general []liveCand, total int) []liveCand {
	p := &picker{total: total, need: map[string]int{}, used: map[string]bool{}, taken: map[int64]int{}}
	for _, step := range liveRamp(total) {
		p.need[step.Level] = step.N
	}
	p.takeAll(topic)
	p.takeAll(general)
	slices.SortStableFunc(p.chosen, func(a, b liveCand) int {
		return slices.Index(Difficulties, a.level) - slices.Index(Difficulties, b.level)
	})
	return p.chosen
}

func lockDraws(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, liveDrawLock)
	return err
}

// LiveQuestions draws the total questions of one room game and returns their content, at the level served. They
// count as played from now on, in every pool.
func (s *Service) LiveQuestions(ctx context.Context, topic LiveTopic, total int) ([]PlayQuestion, error) {
	var out []PlayQuestion
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockDraws(ctx, tx); err != nil {
			return err
		}
		own, marks, err := s.topicCands(ctx, tx, topic)
		if err != nil {
			return err
		}
		general, err := s.general(ctx, tx, "")
		if err != nil {
			return err
		}
		picked := pickLive(own, general, total)
		if len(picked) < total {
			return ErrNotEnough
		}
		ids := make([]string, len(picked))
		for i, c := range picked {
			ids[i] = c.id
		}
		var draw int64
		if err := tx.QueryRow(ctx, `SELECT nextval('live_draw_seq')`).Scan(&draw); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO live_question_draws (draw, question_id, drawn_at) SELECT $1, unnest($2::text[]), $3`,
			draw, ids, s.now()); err != nil {
			return err
		}
		// A pool that had to give a question it already gave this round has none left: this game starts its next round.
		var again []int64
		for _, c := range picked {
			for _, p := range c.pools {
				if c.last > marks[p].round && !slices.Contains(again, p) {
					again = append(again, p)
				}
			}
		}
		if len(again) > 0 {
			if _, err := tx.Exec(ctx, `UPDATE live_pools SET round_draw = $2 WHERE id = ANY($1)`, again, draw-1); err != nil {
				return err
			}
		}
		byID, err := getQuestions(ctx, tx, ids)
		if err != nil {
			return err
		}
		out = make([]PlayQuestion, 0, total)
		for _, id := range ids {
			q := byID[id]
			if q == nil {
				return ErrNotEnough
			}
			p := q.Play()
			p.Difficulty = q.EffectiveLevel()
			out = append(out, p)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// PoolCount is how much of some pools together is unplayed. Near duplicates, and a question in two of the pools,
// count once.
type PoolCount struct {
	Total int `json:"total"`
	Left  int `json:"left"`
}

func (s *Service) CountPools(ctx context.Context, pools []int64) (PoolCount, error) {
	var out PoolCount
	list, marks, err := s.poolCands(ctx, s.pool, LiveTopic{PoolIDs: pools}.Pools())
	if err != nil {
		return out, err
	}
	seen := map[string]bool{}
	for _, c := range list {
		if seen[c.key] {
			continue
		}
		seen[c.key] = true
		out.Total++
		if !slices.ContainsFunc(c.pools, func(p int64) bool { return c.last > marks[p].round }) {
			out.Left++
		}
	}
	return out, nil
}

// ResetPool makes every question of a pool count as unplayed there. Other pools that share one are not changed.
func (s *Service) ResetPool(ctx context.Context, actor auth.Principal, id int64) (*LivePool, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can reset a pool")
	}
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockDraws(ctx, tx); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE live_pools SET round_draw = d.last, reset_draw = d.last
			FROM (SELECT coalesce(max(draw), 0) AS last FROM live_question_draws) d WHERE id = $1`, id)
		if err == nil && tag.RowsAffected() == 0 {
			return errNoPool
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.Pool(ctx, id)
}
