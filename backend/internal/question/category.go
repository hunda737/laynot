package question

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// Icons and Colors are what staff can choose from. The app has a drawing for each: keep them the same as
// CATEGORY_ICONS and CATEGORY_COLORS in app/src/lib/categories.ts, and as admin/src/features/categories/look.ts.
var (
	Icons = strings.Fields(`flag earth football flask film musical-notes bulb book business star trophy heart restaurant
		car airplane paw leaf planet calculator color-palette game-controller phone-portrait hardware-chip people person
		cash cart shirt medkit school newspaper time language camera tv mic fitness basketball bicycle sunny library
		rocket cafe home hammer globe`)
	Colors = strings.Fields(`amber orange red pink purple indigo blue cyan teal green lime slate`)
)

const (
	categoryLock    = 7301990 // one change to the categories at a time
	maxCategoryName = 40
	maxCategoryID   = 24
)

// NotHidden is true for a questions row aliased q whose category players can see.
const NotHidden = `NOT EXISTS (SELECT 1 FROM categories hc WHERE hc.id = q.category_id AND hc.hidden)`

// StaffCategory is a category as the portal shows it.
type StaffCategory struct {
	Category
	// Counts is how many questions the category has in each status.
	Counts map[string]int `json:"counts"`
	// Needed is how many questions Topic Play wants before it offers the category.
	Needed int `json:"needed"`
	// Used is true once anything refers to the category, so it can only be hidden and not deleted.
	Used      bool      `json:"used"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// usedSQL is true when anything refers to the category c: questions now or in their history, or games.
const usedSQL = `(EXISTS (SELECT 1 FROM questions x WHERE x.category_id = c.id)
	OR EXISTS (SELECT 1 FROM question_revisions x WHERE x.snapshot ->> 'category' = c.id)
	OR EXISTS (SELECT 1 FROM player_category x WHERE x.category_id = c.id)
	OR EXISTS (SELECT 1 FROM topic_rounds x WHERE x.category_id = c.id)
	OR EXISTS (SELECT 1 FROM duels x WHERE x.category = c.id)
	OR EXISTS (SELECT 1 FROM room_games x WHERE x.category = c.id))`

func (s *Service) staffCategories(ctx context.Context, q db.Querier, id string) ([]StaffCategory, error) {
	// ready is ServableSQL without the hidden rule: what Topic Play would have if the category were shown.
	rows, err := q.Query(ctx, `SELECT c.id, c.sort_order, c.icon, c.color, c.name, c.hidden, c.updated_at, `+usedSQL+`,
			coalesce((SELECT jsonb_object_agg(status, n) FROM
				(SELECT status, count(*) n FROM questions WHERE category_id = c.id GROUP BY status) x), '{}'),
			(SELECT count(DISTINCT coalesce(q.group_id, q.id)) FROM questions q
				WHERE q.category_id = c.id AND `+readySQL("$1", "$2", "$3")+`)
		FROM categories c WHERE $4 = '' OR c.id = $4 ORDER BY c.sort_order`, s.now(), s.Today(), ReleaseDays, id)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (StaffCategory, error) {
		c := StaffCategory{Needed: MinPlayable}
		var counts map[string]int
		err := row.Scan(&c.ID, &c.SortOrder, &c.Icon, &c.Color, &c.Name, &c.Hidden, &c.UpdatedAt, &c.Used, &counts, &c.Servable)
		c.Counts = map[string]int{StatusDraft: 0, StatusInReview: 0, StatusPublished: 0, StatusRetired: 0}
		for k, n := range counts {
			c.Counts[k] = n
		}
		c.Playable = !c.Hidden && c.Servable >= MinPlayable
		return c, err
	})
}

func (s *Service) StaffCategories(ctx context.Context) ([]StaffCategory, error) {
	return s.staffCategories(ctx, s.pool, "")
}

func (s *Service) staffCategory(ctx context.Context, id string) (*StaffCategory, error) {
	list, err := s.staffCategories(ctx, s.pool, id)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, errNoCategory
	}
	return &list[0], nil
}

var errNoCategory = httpx.NotFound("no such category")

// CategoryInput is a new category, or the fields to change on one.
type CategoryInput struct {
	Name   *Localized `json:"name"`
	Icon   *string    `json:"icon"`
	Color  *string    `json:"color"`
	Hidden *bool      `json:"hidden"`
}

func (in *CategoryInput) check() error {
	if in.Name != nil {
		n := Localized{En: strings.TrimSpace(in.Name.En), Am: strings.TrimSpace(in.Name.Am)}
		for _, v := range []string{n.En, n.Am} {
			if v == "" || utf8.RuneCountInString(v) > maxCategoryName {
				return httpx.BadRequest("name_invalid", fmt.Sprintf("a category needs a name of 1 to %d characters in English and Amharic", maxCategoryName))
			}
		}
		in.Name = &n
	}
	if in.Icon != nil && !slices.Contains(Icons, *in.Icon) {
		return httpx.BadRequest("icon_invalid", "choose one of the icons in the list")
	}
	if in.Color != nil && !slices.Contains(Colors, *in.Color) {
		return httpx.BadRequest("color_invalid", "choose one of the colours in the list")
	}
	return nil
}

// changeCategories runs fn in a transaction that nobody else is changing the categories in.
func (s *Service) changeCategories(ctx context.Context, fn func(tx pgx.Tx) error) error {
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, categoryLock); err != nil {
			return err
		}
		return fn(tx)
	})
}

// nameFree refuses a name another category has, in either language.
func nameFree(ctx context.Context, tx pgx.Tx, id string, n Localized) error {
	var taken bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id <> $1
		AND (lower(name ->> 'en') = lower($2) OR lower(name ->> 'am') = lower($3)))`, id, n.En, n.Am).Scan(&taken)
	if err == nil && taken {
		return httpx.Conflict("name_taken", "another category already has that name")
	}
	return err
}

// categoryID makes an id from an English name: only a-z and 0-9, starting with a letter. There is no hyphen
// because a question's id is the start of its category's id, a hyphen and a number.
func categoryID(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9' && b.Len() > 0) {
			b.WriteRune(r)
		}
		if b.Len() == maxCategoryID {
			break
		}
	}
	return b.String()
}

// CreateCategory adds a category at the end of the list. It starts hidden, so it can be filled first.
func (s *Service) CreateCategory(ctx context.Context, actor auth.Principal, in CategoryInput) (*StaffCategory, error) {
	if in.Name == nil || in.Icon == nil || in.Color == nil {
		return nil, httpx.BadRequest("category_incomplete", "a category needs a name, an icon and a colour")
	}
	if err := in.check(); err != nil {
		return nil, err
	}
	base := categoryID(in.Name.En)
	if len(base) < 2 {
		return nil, httpx.BadRequest("name_invalid", "the English name needs at least two letters from a to z")
	}
	var id string
	err := s.changeCategories(ctx, func(tx pgx.Tx) error {
		if err := nameFree(ctx, tx, "", *in.Name); err != nil {
			return err
		}
		for n := 1; ; n++ {
			id = base
			if n > 1 {
				id += strconv.Itoa(n)
			}
			if id == "mixed" { // what games call "any category"
				continue
			}
			if taken, err := categoryExists(ctx, tx, id); err != nil {
				return err
			} else if !taken {
				break
			}
		}
		name, _ := json.Marshal(in.Name)
		_, err := tx.Exec(ctx, `INSERT INTO categories (id, sort_order, icon, color, name, hidden, updated_by, updated_at)
			VALUES ($1, (SELECT coalesce(max(sort_order), -1) + 1 FROM categories), $2, $3, $4, true, $5, $6)`,
			id, *in.Icon, *in.Color, name, actor.UserID, s.now())
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.staffCategory(ctx, id)
}

// UpdateCategory renames, restyles, hides or shows a category. Its id never changes.
func (s *Service) UpdateCategory(ctx context.Context, actor auth.Principal, id string, in CategoryInput) (*StaffCategory, error) {
	if err := in.check(); err != nil {
		return nil, err
	}
	err := s.changeCategories(ctx, func(tx pgx.Tx) error {
		if ok, err := categoryExists(ctx, tx, id); err != nil {
			return err
		} else if !ok {
			return errNoCategory
		}
		var name []byte
		if in.Name != nil {
			if err := nameFree(ctx, tx, id, *in.Name); err != nil {
				return err
			}
			name, _ = json.Marshal(in.Name)
		}
		if in.Hidden != nil && *in.Hidden {
			var others bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id <> $1 AND NOT hidden)`, id).Scan(&others); err != nil {
				return err
			}
			if !others {
				return httpx.Conflict("last_category", "players need at least one category; show another one first")
			}
		}
		_, err := tx.Exec(ctx, `UPDATE categories SET name = coalesce($2::jsonb, name), icon = coalesce($3, icon),
				color = coalesce($4, color), hidden = coalesce($5::boolean, hidden),
				shown_at = CASE WHEN hidden AND coalesce($5::boolean, true) THEN shown_at ELSE coalesce(shown_at, $7) END,
				updated_by = $6, updated_at = $7
			WHERE id = $1`, id, name, in.Icon, in.Color, in.Hidden, actor.UserID, s.now())
		return err
	})
	if err != nil {
		return nil, err
	}
	if in.Hidden != nil {
		if err := s.refreshUpcoming(ctx); err != nil {
			return nil, err
		}
	}
	return s.staffCategory(ctx, id)
}

// refreshUpcoming works out the warnings of the Daily days still to come again, so one with a question that has
// just been hidden says so.
func (s *Service) refreshUpcoming(ctx context.Context) error {
	rows, err := s.pool.Query(ctx, `SELECT day::text FROM daily_sets WHERE day >= $1::text::date ORDER BY day`, s.Today())
	if err != nil {
		return err
	}
	days, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, day := range days {
		if _, err := s.refreshWarnings(ctx, day); err != nil {
			return err
		}
	}
	return nil
}

// OrderCategories puts the categories in the order given, which must name each of them once.
func (s *Service) OrderCategories(ctx context.Context, actor auth.Principal, ids []string) ([]StaffCategory, error) {
	err := s.changeCategories(ctx, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM categories`)
		if err != nil {
			return err
		}
		have, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		want := slices.Clone(ids)
		slices.Sort(want)
		slices.Sort(have)
		if !slices.Equal(want, have) {
			return httpx.Conflict("categories_changed", "the categories have changed; reload the page and try again")
		}
		_, err = tx.Exec(ctx, `UPDATE categories c SET sort_order = v.n - 1, updated_by = $2, updated_at = $3
			FROM unnest($1::text[]) WITH ORDINALITY AS v (id, n) WHERE c.id = v.id AND c.sort_order <> v.n - 1`,
			ids, actor.UserID, s.now())
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.StaffCategories(ctx)
}

// DeleteCategory removes a category nothing has ever used. Anything else can only be hidden.
func (s *Service) DeleteCategory(ctx context.Context, id string) error {
	used := httpx.Conflict("category_used", "this category has been used, so it can only be hidden")
	err := s.changeCategories(ctx, func(tx pgx.Tx) error {
		var isUsed, others bool
		err := tx.QueryRow(ctx, `SELECT `+usedSQL+`, EXISTS (SELECT 1 FROM categories o WHERE o.id <> c.id AND NOT o.hidden)
			FROM categories c WHERE c.id = $1 FOR UPDATE`, id).Scan(&isUsed, &others)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return errNoCategory
		case err != nil:
			return err
		case isUsed:
			return used
		case !others:
			return httpx.Conflict("last_category", "players need at least one category; show another one first")
		}
		_, err = tx.Exec(ctx, `DELETE FROM categories WHERE id = $1`, id)
		return err
	})
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23503" { // a question arrived meanwhile
		return used
	}
	return err
}

// categoryOpen reports whether a category exists and whether a new game may use it.
func categoryOpen(ctx context.Context, q db.Querier, id string) (exists, open bool, err error) {
	err = q.QueryRow(ctx, `SELECT NOT hidden FROM categories WHERE id = $1`, id).Scan(&open)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	return err == nil, open, err
}
