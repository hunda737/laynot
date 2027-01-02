package question

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/picture"
)

type Service struct {
	pool  *pgxpool.Pool
	tz    *time.Location
	now   func() time.Time
	limit time.Duration // time allowed per daily question
	grace time.Duration // extra allowance for network delay before an answer counts as a timeout

	Links *picture.Fetcher // downloads pictures named by a web link

	mu     sync.Mutex
	marked string // the day whose questions were last marked as used
}

func NewService(pool *pgxpool.Pool, tz *time.Location) *Service {
	return &Service{pool: pool, tz: tz, now: time.Now, limit: QuestionTime, grace: AnswerGrace, Links: picture.NewFetcher()}
}

var errNotFound = httpx.NotFound("question not found")

// --- Player ----------------------------------------------------------------------------------

// Categories is what players see, in order. An app that takes its list from here is also told about hidden
// categories that were once shown, so it can still name the games already played in them.
func (s *Service) Categories(ctx context.Context) ([]Category, error) {
	rows, err := s.pool.Query(ctx, `SELECT c.id, c.sort_order, c.icon, c.color, c.name, c.hidden, count(DISTINCT coalesce(q.group_id, q.id))
		FROM categories c LEFT JOIN questions q ON q.category_id = c.id AND `+ServableSQL("$1", "$2", "$3")+`
		WHERE NOT c.hidden OR c.shown_at IS NOT NULL
		GROUP BY c.id ORDER BY c.sort_order`, s.now(), s.Today(), ReleaseDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Category{}
	for rows.Next() {
		var c Category
		var name []byte
		if err := rows.Scan(&c.ID, &c.SortOrder, &c.Icon, &c.Color, &name, &c.Hidden, &c.Servable); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(name, &c.Name); err != nil {
			return nil, err
		}
		c.Playable = c.Servable >= MinPlayable
		if !client.Knows(ctx, c.ID) || (c.Hidden && !client.AnyCategory(ctx)) {
			continue
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// Practice returns published questions for the unranked modes. Questions reserved for the Daily Challenge
// are left out so practice can't leak them.
func (s *Service) Practice(ctx context.Context, category, level string, n int) ([]PlayQuestion, error) {
	if n < 1 || n > 20 {
		return nil, httpx.BadRequest("n_invalid", "n must be 1 to 20")
	}
	if level == "" {
		level = "mixed"
	}
	if level != "mixed" && !contains(Difficulties, level) {
		return nil, httpx.BadRequest("level_invalid", "level must be easy, medium, hard or mixed")
	}
	// The same rule as Topic Play: questions reserved for the Daily Challenge stay out of it until they
	// are released, and so does anything an editor has scheduled for today or later.
	rows, err := s.pool.Query(ctx, `SELECT `+questionCols+` FROM questions q
		WHERE `+ServableSQL("$1", "$2", "$3")+client.NoPictures(ctx)+`
		  AND ($4 = '' OR q.category_id = $4) AND ($5 = 'mixed' OR q.difficulty = $5)
		ORDER BY random() LIMIT $6`, s.now(), s.Today(), ReleaseDays, category, level, n)
	if err != nil {
		return nil, err
	}
	list, err := scanQuestions(rows)
	if err != nil {
		return nil, err
	}
	out := make([]PlayQuestion, len(list))
	for i, q := range list {
		out[i] = q.Play()
		out[i].Category = client.Category(ctx, q.Category)
	}
	return out, nil
}

var reportReasons = []string{"wrong_answer", "typo", "unclear", "offensive", "other"}

func (s *Service) Report(ctx context.Context, userID int64, questionID, reason, note string) error {
	if !contains(reportReasons, reason) {
		return httpx.BadRequest("reason_invalid", "reason must be one of "+strings.Join(reportReasons, ", "))
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > 500 {
		return httpx.BadRequest("note_too_long", "note must be 500 characters or fewer")
	}
	_, err := s.pool.Exec(ctx, `INSERT INTO question_reports (question_id, user_id, reason, note)
		SELECT id, $2, $3, $4 FROM questions WHERE id = $1 AND status IN ('published', 'retired')`,
		questionID, userID, reason, note)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return httpx.Conflict("already_reported", "you already reported this question")
	}
	if err != nil {
		return err
	}
	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM question_reports
		WHERE question_id = $1 AND user_id = $2 AND status = 'open')`, questionID, userID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return errNotFound
	}
	return nil
}

// --- Admin: questions ------------------------------------------------------------------------

type ListFilter struct {
	Status, Category, Difficulty, Query string
	// Daily is "true" for the questions reserved for the Daily Challenge, "false" for the category ones,
	// and anything else for both.
	Daily string
	// Pool keeps only the questions in that live pool; 0 is every question.
	Pool int64
	Page int
}

type ListItem struct {
	*Question
	OpenReports int       `json:"openReports"`
	LivePools   []PoolRef `json:"livePools"`
}

func (s *Service) List(ctx context.Context, f ListFilter) ([]ListItem, int, error) {
	if f.Page < 1 {
		f.Page = 1
	}
	const size = 50
	where := `($1 = '' OR status = $1) AND ($2 = '' OR category_id = $2) AND ($3 = '' OR difficulty = $3)
		AND ($4 = '' OR id = $4 OR text->>'en' ILIKE '%' || $4 || '%' OR text->>'am' ILIKE '%' || $4 || '%')
		AND ($5 = '' OR daily_eligible = ($5 = 'true'))
		AND ($6 = 0 OR EXISTS (SELECT 1 FROM live_pool_questions m WHERE m.pool_id = $6 AND m.question_id = questions.id))`
	if f.Daily != "true" && f.Daily != "false" {
		f.Daily = ""
	}
	args := []any{f.Status, f.Category, f.Difficulty, strings.TrimSpace(f.Query), f.Daily, f.Pool}

	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM questions WHERE `+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.pool.Query(ctx, `SELECT `+questionCols+`,
			(SELECT count(*) FROM question_reports r WHERE r.question_id = questions.id AND r.status = 'open')
		FROM questions WHERE `+where+` ORDER BY ord LIMIT $7 OFFSET $8`,
		append(args, size, (f.Page-1)*size)...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []ListItem{}
	for rows.Next() {
		var item ListItem
		q, err := scanQuestionExtra(rows, &item.OpenReports)
		if err != nil {
			return nil, 0, err
		}
		item.Question = q
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	ids := make([]string, len(out))
	for i, item := range out {
		ids[i] = item.ID
	}
	pools, err := poolsOf(ctx, s.pool, ids)
	if err != nil {
		return nil, 0, err
	}
	for i := range out {
		out[i].LivePools = append([]PoolRef{}, pools[out[i].ID]...)
	}
	return out, total, nil
}

type Revision struct {
	ID        int64     `json:"id"`
	Version   int       `json:"version"`
	Action    string    `json:"action"`
	Snapshot  Content   `json:"snapshot"`
	ActorID   *int64    `json:"actorId"`
	Note      string    `json:"note"`
	CreatedAt time.Time `json:"createdAt"`
}

type Report struct {
	ID           int64      `json:"id"`
	QuestionID   string     `json:"questionId"`
	QuestionText string     `json:"questionText"`
	UserID       int64      `json:"userId"`
	Reason       string     `json:"reason"`
	Note         string     `json:"note"`
	Status       string     `json:"status"`
	CreatedAt    time.Time  `json:"createdAt"`
	ResolvedBy   *int64     `json:"resolvedBy"`
	ResolvedAt   *time.Time `json:"resolvedAt"`
}

// QuestionStats is what players' answers say about a question. FirstAnswered and FirstCorrect count each
// player's first answer only: that is the honest signal of how hard it is.
type QuestionStats struct {
	Shown         int `json:"shown"`
	Answered      int `json:"answered"`
	Correct       int `json:"correct"`
	FirstAnswered int `json:"firstAnswered"`
	FirstCorrect  int `json:"firstCorrect"`
	Skips         int `json:"skips"`
	AvgMs         int `json:"avgMs"` // average time to answer in the Daily Challenge, the only mode with a timer
}

type Detail struct {
	*Question
	Revisions []Revision     `json:"revisions"`
	Reports   []Report       `json:"reports"`
	Stats     *QuestionStats `json:"stats"` // nil until someone has seen the question
	LivePools []PoolRef      `json:"livePools"`
}

func (s *Service) Detail(ctx context.Context, id string) (*Detail, error) {
	q, err := getQuestion(ctx, s.pool, id, false)
	if errors.Is(err, errNoQuestion) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	d := &Detail{Question: q, Revisions: []Revision{}}
	rows, err := s.pool.Query(ctx, `SELECT id, version, action, snapshot, actor_id, note, created_at
		FROM question_revisions WHERE question_id = $1 ORDER BY id DESC LIMIT 50`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var r Revision
		var snap []byte
		if err := rows.Scan(&r.ID, &r.Version, &r.Action, &snap, &r.ActorID, &r.Note, &r.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(snap, &r.Snapshot)
		d.Revisions = append(d.Revisions, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	d.Reports, err = s.Reports(ctx, "open", id, 1)
	if err != nil {
		return nil, err
	}
	pools, err := poolsOf(ctx, s.pool, []string{id})
	if err != nil {
		return nil, err
	}
	d.LivePools = append([]PoolRef{}, pools[id]...)
	var st QuestionStats
	var totalMs int64
	err = s.pool.QueryRow(ctx, `SELECT shown, answered, correct, first_answered, first_correct, skips, total_ms
		FROM question_stats WHERE question_id = $1`, id).
		Scan(&st.Shown, &st.Answered, &st.Correct, &st.FirstAnswered, &st.FirstCorrect, &st.Skips, &totalMs)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return d, nil
	case err != nil:
		return nil, err
	}
	if st.Answered > 0 {
		st.AvgMs = int(totalMs / int64(st.Answered))
	}
	d.Stats = &st
	return d, nil
}

// Create adds a draft. Its id continues the category's numbering ("bks-101" after "bks-100"). With a poolID
// (0 for none) it belongs to that live pool from the start, so no other game ever serves it.
func (s *Service) Create(ctx context.Context, actor auth.Principal, c Content, poolID int64) (*Question, error) {
	c.Normalize()
	if err := c.Validate(); err != nil {
		return nil, err
	}
	if poolID != 0 && c.Daily {
		return nil, errPoolDaily
	}
	var q *Question
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		// One create at a time, so the next id and ord can't collide.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7301956)`); err != nil {
			return err
		}
		if ok, err := categoryExists(ctx, tx, c.Category); err != nil {
			return err
		} else if !ok {
			return httpx.BadRequest("category_invalid", "unknown category "+strconv.Quote(c.Category))
		}
		if poolID != 0 {
			if _, err := lockPool(ctx, tx, poolID); err != nil {
				return err
			}
		}
		var err error
		if q, err = insertDraft(ctx, tx, actor, c, ""); err != nil || poolID == 0 {
			return err
		}
		return s.putInPool(ctx, tx, actor, poolID, q.ID)
	})
	return q, err
}

// insertDraft adds one validated question as a draft and logs its first revision. The caller holds
// the advisory lock and has checked the category.
func insertDraft(ctx context.Context, tx pgx.Tx, actor auth.Principal, c Content, note string) (*Question, error) {
	if err := checkPicture(ctx, tx, c.Picture); err != nil {
		return nil, err
	}
	id, err := nextID(ctx, tx, c.Category)
	if err != nil {
		return nil, err
	}
	text, choices, fact := marshalContent(c)
	if _, err := tx.Exec(ctx, `INSERT INTO questions
		(id, category_id, difficulty, text, choices, fact, daily_eligible, status, ord, created_by, updated_by,
		 tags, group_id, expires_at, level_locked, picture)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', (SELECT COALESCE(max(ord), -1) + 1 FROM questions), $8, $8,
		 $9, NULLIF($10, ''), $11, $12, $13)`,
		id, c.Category, c.Difficulty, text, choices, fact, c.Daily, actor.UserID,
		c.Tags, c.GroupID, c.ExpiresAt, c.LevelLocked, c.Picture); err != nil {
		return nil, err
	}
	q, err := getQuestion(ctx, tx, id, false)
	if err != nil {
		return nil, err
	}
	return q, writeRevision(ctx, tx, q, "created", actor.UserID, note)
}

// nextID uses the prefix most of the category's questions have (movies has a few "ent-" ids) and
// the next number for that prefix across the whole bank.
func nextID(ctx context.Context, tx pgx.Tx, category string) (string, error) {
	var prefix string
	err := tx.QueryRow(ctx, `SELECT split_part(id, '-', 1) p FROM questions WHERE category_id = $1
		GROUP BY p ORDER BY count(*) DESC, p LIMIT 1`, category).Scan(&prefix)
	if errors.Is(err, pgx.ErrNoRows) {
		prefix = category
		if len(prefix) > 3 {
			prefix = prefix[:3]
		}
	} else if err != nil {
		return "", err
	}
	var n int
	err = tx.QueryRow(ctx, `SELECT COALESCE(max(split_part(id, '-', 2)::int), 0) + 1 FROM questions
		WHERE split_part(id, '-', 1) = $1 AND split_part(id, '-', 2) ~ '^[0-9]+$'`, prefix).Scan(&n)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s-%d", prefix, n), nil
}

// ContentPatch holds the fields to change; nil fields stay as they are.
type ContentPatch struct {
	Category   *string       `json:"category"`
	Difficulty *string       `json:"difficulty"`
	Text       *Localized    `json:"text"`
	Choices    *[4]Localized `json:"choices"`
	Fact       *Localized    `json:"fact"`
	Daily      *bool         `json:"daily"`
	Picture    *string       `json:"picture"` // "" takes the picture away

	Tags        *[]string  `json:"tags"`
	GroupID     *string    `json:"groupId"`
	ExpiresAt   *time.Time `json:"expiresAt"`
	ClearExpiry bool       `json:"clearExpiry"` // expiresAt: null can't be told apart from "unchanged"
	LevelLocked *bool      `json:"levelLocked"`
	// The version the editor started from; a mismatch means someone else saved first.
	Version int `json:"version"`
}

// Update edits a question. Editors can change drafts and questions in review; published and retired
// questions need an admin, because a change to them reaches players straight away.
func (s *Service) Update(ctx context.Context, actor auth.Principal, id string, p ContentPatch) (*Question, error) {
	var q *Question
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		cur, err := getQuestion(ctx, tx, id, true)
		if errors.Is(err, errNoQuestion) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		if (cur.Status == StatusPublished || cur.Status == StatusRetired) && !actor.IsAdmin() {
			return httpx.Forbidden("only an admin can edit a " + cur.Status + " question")
		}
		if p.Version != 0 && p.Version != cur.Version {
			return httpx.Conflict("version_conflict", fmt.Sprintf("someone saved this question first (now version %d)", cur.Version))
		}
		c := cur.Content()
		if p.Category != nil {
			c.Category = *p.Category
		}
		if p.Difficulty != nil {
			c.Difficulty = *p.Difficulty
		}
		if p.Text != nil {
			c.Text = *p.Text
		}
		if p.Choices != nil {
			c.Choices = *p.Choices
		}
		if p.Fact != nil {
			c.Fact = *p.Fact
		}
		if p.Picture != nil {
			c.Picture = *p.Picture
		}
		if p.Daily != nil {
			c.Daily = *p.Daily
		}
		if p.Tags != nil {
			c.Tags = *p.Tags
		}
		if p.GroupID != nil {
			c.GroupID = *p.GroupID
		}
		if p.ExpiresAt != nil {
			c.ExpiresAt = p.ExpiresAt
		} else if p.ClearExpiry {
			c.ExpiresAt = nil
		}
		if p.LevelLocked != nil {
			c.LevelLocked = *p.LevelLocked
		}
		c.Normalize()
		if err := c.Validate(); err != nil {
			return err
		}
		if ok, err := categoryExists(ctx, tx, c.Category); err != nil {
			return err
		} else if !ok {
			return httpx.BadRequest("category_invalid", "unknown category "+strconv.Quote(c.Category))
		}
		if c.Daily && !cur.Daily {
			pools, err := poolsOf(ctx, tx, []string{id})
			if err != nil {
				return err
			}
			if len(pools[id]) > 0 {
				return httpx.Conflict("in_live_pool", "take it out of the live question pools first")
			}
		}
		if err := checkPicture(ctx, tx, c.Picture); err != nil {
			return err
		}
		text, choices, fact := marshalContent(c)
		if _, err := tx.Exec(ctx, `UPDATE questions SET category_id = $2, difficulty = $3, text = $4, choices = $5,
			fact = $6, daily_eligible = $7, version = version + 1, updated_by = $8, updated_at = now(),
			tags = $9, group_id = NULLIF($10, ''), expires_at = $11, level_locked = $12, picture = $13
			WHERE id = $1`, id, c.Category, c.Difficulty, text, choices, fact, c.Daily, actor.UserID,
			c.Tags, c.GroupID, c.ExpiresAt, c.LevelLocked, c.Picture); err != nil {
			return err
		}
		if q, err = getQuestion(ctx, tx, id, false); err != nil {
			return err
		}
		return writeRevision(ctx, tx, q, "edited", actor.UserID, "")
	})
	return q, err
}

// Workflow actions and the status each one moves from and to.
var transitions = map[string]struct{ from, to, logged string }{
	"submit":  {StatusDraft, StatusInReview, "submitted"},
	"approve": {StatusInReview, StatusPublished, "approved"},
	"reject":  {StatusInReview, StatusDraft, "rejected"},
	"retire":  {StatusPublished, StatusRetired, "retired"},
	"reopen":  {StatusRetired, StatusDraft, "reopened"},
}

func (s *Service) Transition(ctx context.Context, actor auth.Principal, id, action, note string) (*Question, error) {
	return s.transition(ctx, actor, id, action, note, false)
}

func (s *Service) transition(ctx context.Context, actor auth.Principal, id, action, note string, publish bool) (*Question, error) {
	verb := action
	if publish {
		verb = "publish"
	}
	t, ok := transitions[action]
	if !ok {
		return nil, httpx.NotFound("unknown action")
	}
	note = strings.TrimSpace(note)
	if action == "reject" && note == "" {
		return nil, httpx.BadRequest("note_required", "say why the question is being sent back")
	}
	var q *Question
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		cur, err := getQuestion(ctx, tx, id, true)
		if errors.Is(err, errNoQuestion) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		// Only Bulk asks to publish: an admin may take a draft through review in one step.
		if publish && cur.Status == StatusDraft {
			if !actor.IsAdmin() {
				return httpx.Forbidden("only an admin can publish a draft without a review")
			}
			if _, err := tx.Exec(ctx, `UPDATE questions SET status = $2, updated_at = now() WHERE id = $1`, id, StatusInReview); err != nil {
				return err
			}
			if cur, err = getQuestion(ctx, tx, id, true); err != nil {
				return err
			}
			if err := writeRevision(ctx, tx, cur, "submitted", actor.UserID, ""); err != nil {
				return err
			}
		}
		if cur.Status != t.from {
			return httpx.Conflict("bad_status", fmt.Sprintf("can't %s a question that is %s", verb, cur.Status))
		}
		// Two people see every question before it goes live, unless an admin approves.
		if action == "approve" && !actor.IsAdmin() && cur.UpdatedBy != nil && *cur.UpdatedBy == actor.UserID {
			return httpx.Forbidden("someone other than the last editor must approve this question")
		}
		sql := `UPDATE questions SET status = $2, updated_at = now() WHERE id = $1`
		if action == "approve" {
			sql = `UPDATE questions SET status = $2, reviewed_by = $3, published_at = now(), updated_at = now() WHERE id = $1`
		}
		args := []any{id, t.to}
		if action == "approve" {
			args = append(args, actor.UserID)
		}
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			return err
		}
		if q, err = getQuestion(ctx, tx, id, false); err != nil {
			return err
		}
		return writeRevision(ctx, tx, q, t.logged, actor.UserID, note)
	})
	return q, err
}

// maxBulk is how many questions one bulk request may change.
const maxBulk = 500

type BulkFailure struct {
	ID      string `json:"id"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type BulkResult struct {
	Done   []string      `json:"done"`
	Failed []BulkFailure `json:"failed"`
}

// Bulk runs one action on many questions, under the same rules as one at a time. Each question is changed on
// its own, so one that can't be changed doesn't hold back the rest. On top of the workflow actions it takes
// "publish": approve what is in review and, for admins, drafts too.
func (s *Service) Bulk(ctx context.Context, actor auth.Principal, ids []string, action, note string) (*BulkResult, error) {
	publish := action == "publish"
	if publish {
		action = "approve"
	}
	if _, ok := transitions[action]; !ok {
		return nil, httpx.BadRequest("bad_action", "unknown action")
	}
	if action == "reject" && strings.TrimSpace(note) == "" {
		return nil, httpx.BadRequest("note_required", "say why the questions are being sent back")
	}
	if len(ids) == 0 || len(ids) > maxBulk {
		return nil, httpx.BadRequest("bad_ids", fmt.Sprintf("choose between 1 and %d questions", maxBulk))
	}
	out := &BulkResult{Done: []string{}, Failed: []BulkFailure{}}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		_, err := s.transition(ctx, actor, id, action, note, publish)
		var apiErr *httpx.Error
		switch {
		case err == nil:
			out.Done = append(out.Done, id)
		case errors.As(err, &apiErr):
			out.Failed = append(out.Failed, BulkFailure{id, apiErr.Code, apiErr.Message})
		case ctx.Err() != nil:
			return nil, err
		default:
			// The ones before it are already saved, so say which one broke rather than hiding them all.
			slog.ErrorContext(ctx, "bulk question change failed", "question", id, "action", action, "err", err)
			out.Failed = append(out.Failed, BulkFailure{id, "internal", "something went wrong"})
		}
	}
	return out, nil
}

// --- Admin: reports --------------------------------------------------------------------------

func (s *Service) Reports(ctx context.Context, status, questionID string, page int) ([]Report, error) {
	if page < 1 {
		page = 1
	}
	const size = 50
	rows, err := s.pool.Query(ctx, `SELECT r.id, r.question_id, q.text->>'en', r.user_id, r.reason, r.note, r.status,
			r.created_at, r.resolved_by, r.resolved_at
		FROM question_reports r JOIN questions q ON q.id = r.question_id
		WHERE ($1 = '' OR r.status = $1) AND ($2 = '' OR r.question_id = $2)
		ORDER BY r.created_at LIMIT $3 OFFSET $4`, status, questionID, size, (page-1)*size)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Report{}
	for rows.Next() {
		var r Report
		if err := rows.Scan(&r.ID, &r.QuestionID, &r.QuestionText, &r.UserID, &r.Reason, &r.Note, &r.Status,
			&r.CreatedAt, &r.ResolvedBy, &r.ResolvedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Service) ResolveReport(ctx context.Context, actor auth.Principal, id int64, status string) error {
	if status != "resolved" && status != "dismissed" {
		return httpx.BadRequest("status_invalid", "status must be resolved or dismissed")
	}
	tag, err := s.pool.Exec(ctx, `UPDATE question_reports SET status = $2, resolved_by = $3, resolved_at = now()
		WHERE id = $1 AND status = 'open'`, id, status, actor.UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpx.NewError(http.StatusNotFound, "not_found", "no open report with that id")
	}
	return nil
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }
