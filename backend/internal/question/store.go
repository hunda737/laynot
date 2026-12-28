package question

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/picture"
)

var errNoQuestion = errors.New("question not found")

const questionCols = `id, category_id, difficulty, text, choices, fact, daily_eligible, status, ord, version,
	created_by, updated_by, reviewed_by, created_at, updated_at, published_at,
	tags, group_id, expires_at, level_locked, measured_level, last_daily_day::text, picture`

func scanQuestion(row pgx.Row) (*Question, error) { return scanQuestionExtra(row) }

// scanQuestionExtra scans questionCols followed by any extra selected columns.
func scanQuestionExtra(row pgx.Row, extra ...any) (*Question, error) {
	var q Question
	var text, choices, fact []byte
	dest := append([]any{&q.ID, &q.Category, &q.Difficulty, &text, &choices, &fact, &q.Daily, &q.Status, &q.Ord,
		&q.Version, &q.CreatedBy, &q.UpdatedBy, &q.ReviewedBy, &q.CreatedAt, &q.UpdatedAt, &q.PublishedAt,
		&q.Tags, &q.GroupID, &q.ExpiresAt, &q.LevelLocked, &q.MeasuredLevel, &q.LastDailyDay, &q.Picture}, extra...)
	err := row.Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNoQuestion
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(text, &q.Text); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(choices, &q.Choices); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(fact, &q.Fact); err != nil {
		return nil, err
	}
	if q.Tags == nil {
		q.Tags = []string{}
	}
	return &q, nil
}

func scanQuestions(rows pgx.Rows) ([]*Question, error) {
	defer rows.Close()
	out := []*Question{}
	for rows.Next() {
		q, err := scanQuestion(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, q)
	}
	return out, rows.Err()
}

func getQuestion(ctx context.Context, q db.Querier, id string, forUpdate bool) (*Question, error) {
	sql := `SELECT ` + questionCols + ` FROM questions WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	return scanQuestion(q.QueryRow(ctx, sql, id))
}

func getQuestions(ctx context.Context, q db.Querier, ids []string) (map[string]*Question, error) {
	rows, err := q.Query(ctx, `SELECT `+questionCols+` FROM questions WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	list, err := scanQuestions(rows)
	if err != nil {
		return nil, err
	}
	out := make(map[string]*Question, len(list))
	for _, x := range list {
		out[x.ID] = x
	}
	return out, nil
}

func categoryExists(ctx context.Context, q db.Querier, id string) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, id).Scan(&ok)
	return ok, err
}

// checkPicture refuses a picture key nothing is stored under.
func checkPicture(ctx context.Context, q db.Querier, key string) error {
	if key == "" {
		return nil
	}
	ok, err := picture.Exists(ctx, q, key)
	if err == nil && !ok {
		return httpx.BadRequest("question_invalid", "picture is not a picture we have")
	}
	return err
}

func writeRevision(ctx context.Context, q db.Querier, x *Question, action string, actor int64, note string) error {
	snap, err := json.Marshal(x.Content())
	if err != nil {
		return err
	}
	_, err = q.Exec(ctx, `INSERT INTO question_revisions (question_id, version, action, snapshot, actor_id, note)
		VALUES ($1, $2, $3, $4, $5, $6)`, x.ID, x.Version, action, snap, actor, note)
	return err
}

func marshalContent(c Content) (text, choices, fact []byte) {
	text, _ = json.Marshal(c.Text)
	choices, _ = json.Marshal(c.Choices)
	fact, _ = json.Marshal(c.Fact)
	return
}
