package social

import (
	"context"
	"crypto/rand"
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
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
	"laynot/backend/internal/referral"
)

var inviteRE = regexp.MustCompile(`^[0-9a-z]{8}$`)

type Service struct {
	pool      *pgxpool.Pool
	questions *question.Service
	now       func() time.Time
}

func NewService(pool *pgxpool.Pool, q *question.Service) *Service {
	return &Service{pool: pool, questions: q, now: time.Now}
}

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }

func lock(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, lockKey)
	return err
}

func conflict(code, msg string) error { return httpx.Conflict(code, msg) }

// --- Friends ---------------------------------------------------------------------------------

// Friends lists the caller's friends, with the caller's own code.
func (s *Service) Friends(ctx context.Context, userID int64) (*FriendsSummary, error) {
	code, err := referral.EnsureCode(ctx, s.pool, userID)
	if err != nil {
		return nil, err
	}
	ids, names, err := s.friendIDs(ctx, userID)
	if err != nil {
		return nil, err
	}
	codes, err := referral.CodesFor(ctx, s.pool, ids)
	if err != nil {
		return nil, err
	}
	out := &FriendsSummary{Code: code, Friends: []Friend{}}
	for i, id := range ids {
		out.Friends = append(out.Friends, Friend{ID: codes[id], Name: names[i]})
	}
	return out, nil
}

// friendIDs are the caller's active friends, by name.
func (s *Service) friendIDs(ctx context.Context, userID int64) (ids []int64, names []string, err error) {
	rows, err := s.pool.Query(ctx, `SELECT u.id, u.display_name FROM friendships f JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = $1 AND u.status = 'active' ORDER BY lower(u.display_name), u.id`, userID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, nil, err
		}
		ids, names = append(ids, id), append(names, name)
	}
	return ids, names, rows.Err()
}

// AddFriend makes a mutual friendship from a code.
func (s *Service) AddFriend(ctx context.Context, userID int64, code string) (*Friend, error) {
	code = strings.ToLower(strings.TrimSpace(code))
	if !referral.ValidCode(code) {
		return nil, httpx.BadRequest("bad_code", "that isn't a friend code")
	}
	var out *Friend
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		own, err := referral.EnsureCode(ctx, tx, userID)
		if err != nil {
			return err
		}
		if code == own {
			return conflict("self", "that is your own code")
		}
		friendID, ok, err := referral.OwnerOf(ctx, tx, code)
		if err != nil {
			return err
		}
		if !ok {
			return httpx.NewError(http.StatusNotFound, "unknown_code", "no player has that code")
		}
		var already bool
		var mine, theirs int
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2),
				(SELECT count(*) FROM friendships WHERE user_id = $1), (SELECT count(*) FROM friendships WHERE user_id = $2)`,
			userID, friendID).Scan(&already, &mine, &theirs); err != nil {
			return err
		}
		if already {
			return conflict("already", "you are already friends")
		}
		if mine >= MaxFriends || theirs >= MaxFriends {
			return conflict("full", "a friends list is full")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO friendships (user_id, friend_id, created_at) VALUES ($1, $2, $3), ($2, $1, $3)`,
			userID, friendID, s.now()); err != nil {
			return err
		}
		var name string
		if err := tx.QueryRow(ctx, `SELECT display_name FROM users WHERE id = $1`, friendID).Scan(&name); err != nil {
			return err
		}
		out = &Friend{ID: code, Name: name}
		return nil
	})
	return out, err
}

// RemoveFriend ends a friendship both ways. Removing someone who isn't a friend is not an error.
func (s *Service) RemoveFriend(ctx context.Context, userID int64, code string) error {
	friendID, ok, err := referral.UserByCode(ctx, s.pool, strings.ToLower(strings.TrimSpace(code)))
	if err != nil || !ok {
		return err
	}
	_, err = s.pool.Exec(ctx, `DELETE FROM friendships WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`, userID, friendID)
	return err
}

// --- Leagues ---------------------------------------------------------------------------------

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

func notFound() error { return httpx.NewError(http.StatusNotFound, "not_found", "league not found") }

func parseID(id string) (int64, error) {
	n, err := strconv.ParseInt(id, 10, 64)
	if err != nil || n < 1 {
		return 0, notFound()
	}
	return n, nil
}

func (s *Service) record(ctx context.Context, q db.Querier, leagueID int64, action string, actor, subject *int64, note string) error {
	_, err := q.Exec(ctx, `INSERT INTO league_events (league_id, action, actor_id, user_id, note, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		leagueID, action, actor, subject, note, s.now())
	return err
}

const playerLeagueSelect = `SELECT l.id, l.name, l.invite, l.owner_id = $1, m.joined_at,
		(SELECT count(*) FROM league_members x JOIN users u ON u.id = x.user_id WHERE x.league_id = l.id AND u.status = 'active')
	FROM leagues l JOIN league_members m ON m.league_id = l.id AND m.user_id = $1`

func scanLeague(row pgx.Row) (League, error) {
	var l League
	var id int64
	var joined time.Time
	if err := row.Scan(&id, &l.Name, &l.Invite, &l.Owner, &joined, &l.MemberCount); err != nil {
		return l, err
	}
	l.ID, l.JoinedAt = strconv.FormatInt(id, 10), joined.UnixMilli()
	return l, nil
}

// Leagues are the caller's open leagues, newest membership first. A closed league drops out of the list.
func (s *Service) Leagues(ctx context.Context, userID int64) ([]League, error) {
	rows, err := s.pool.Query(ctx, playerLeagueSelect+` WHERE l.closed_at IS NULL ORDER BY m.joined_at DESC, l.id DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []League{}
	for rows.Next() {
		l, err := scanLeague(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func (s *Service) league(ctx context.Context, q db.Querier, userID, id int64) (*League, error) {
	l, err := scanLeague(q.QueryRow(ctx, playerLeagueSelect+` WHERE l.id = $2 AND l.closed_at IS NULL`, userID, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound()
	}
	if err != nil {
		return nil, err
	}
	return &l, nil
}

func (s *Service) CreateLeague(ctx context.Context, userID int64, name string) (*League, error) {
	name = strings.TrimSpace(name)
	if n := len([]rune(name)); n < nameMin || n > nameMax {
		return nil, httpx.BadRequest("league_invalid", fmt.Sprintf("a league name is %d to %d characters", nameMin, nameMax))
	}
	var out *League
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var owned int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM leagues WHERE owner_id = $1 AND closed_at IS NULL`, userID).Scan(&owned); err != nil {
			return err
		}
		if owned >= MaxOwned {
			return conflict("league_limit", fmt.Sprintf("you can own up to %d leagues", MaxOwned))
		}
		now := s.now()
		var id int64
		for range 5 {
			invite, err := newInvite()
			if err != nil {
				return err
			}
			err = tx.QueryRow(ctx, `INSERT INTO leagues (name, invite, owner_id, created_at) VALUES ($1, $2, $3, $4)
				ON CONFLICT (invite) DO NOTHING RETURNING id`, name, invite, userID, now).Scan(&id)
			if err == nil {
				break
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if id == 0 {
			return errors.New("could not make an invite")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO league_members (league_id, user_id, joined_at) VALUES ($1, $2, $3)`, id, userID, now); err != nil {
			return err
		}
		if err := s.record(ctx, tx, id, actCreated, &userID, nil, name); err != nil {
			return err
		}
		l, err := s.league(ctx, tx, userID, id)
		out = l
		return err
	})
	return out, err
}

// Join adds the caller to the league the invite belongs to.
func (s *Service) Join(ctx context.Context, userID int64, invite string) (*JoinResult, error) {
	invite = strings.ToLower(strings.TrimSpace(invite))
	if !inviteRE.MatchString(invite) {
		return nil, httpx.BadRequest("bad_invite", "that isn't a league invite")
	}
	var out *JoinResult
	err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var id int64
		var closed *time.Time
		err := tx.QueryRow(ctx, `SELECT id, closed_at FROM leagues WHERE invite = $1`, invite).Scan(&id, &closed)
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return err
		}
		if closed != nil {
			return httpx.NewError(http.StatusGone, "closed", "this league has been closed")
		}
		var already bool
		var members int
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM league_members WHERE league_id = $1 AND user_id = $2),
			(SELECT count(*) FROM league_members x JOIN users u ON u.id = x.user_id WHERE x.league_id = $1 AND u.status = 'active')`,
			id, userID).Scan(&already, &members); err != nil {
			return err
		}
		if !already {
			if members >= MaxMembers {
				return conflict("full", "this league is full")
			}
			if _, err := tx.Exec(ctx, `INSERT INTO league_members (league_id, user_id, joined_at) VALUES ($1, $2, $3)`, id, userID, s.now()); err != nil {
				return err
			}
			if err := s.record(ctx, tx, id, actJoined, &userID, nil, ""); err != nil {
				return err
			}
		}
		l, err := s.league(ctx, tx, userID, id)
		if err != nil {
			return err
		}
		out = &JoinResult{OK: true, League: *l, Already: already}
		return nil
	})
	return out, err
}

type memberRow struct {
	id     int64
	name   string
	owner  bool
	joined time.Time
}

// activeMembers lists a league's active players, the owner first.
func (s *Service) activeMembers(ctx context.Context, q db.Querier, leagueID int64) ([]memberRow, error) {
	rows, err := q.Query(ctx, `SELECT u.id, u.display_name, u.id = l.owner_id, m.joined_at
		FROM league_members m JOIN leagues l ON l.id = m.league_id JOIN users u ON u.id = m.user_id
		WHERE m.league_id = $1 AND u.status = 'active' ORDER BY (u.id = l.owner_id) DESC, m.joined_at, u.id`, leagueID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []memberRow
	for rows.Next() {
		var m memberRow
		if err := rows.Scan(&m.id, &m.name, &m.owner, &m.joined); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// Get is the league and its members. It is a 404 for anyone who is not a member, and once closed.
func (s *Service) Get(ctx context.Context, userID int64, id string) (*LeagueDetail, error) {
	n, err := parseID(id)
	if err != nil {
		return nil, err
	}
	l, err := s.league(ctx, s.pool, userID, n)
	if err != nil {
		return nil, err
	}
	ms, err := s.activeMembers(ctx, s.pool, n)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(ms))
	for i, m := range ms {
		ids[i] = m.id
	}
	codes, err := referral.CodesFor(ctx, s.pool, ids)
	if err != nil {
		return nil, err
	}
	out := &LeagueDetail{League: *l, Members: []Member{}}
	for _, m := range ms {
		out.Members = append(out.Members, Member{ID: codes[m.id], Name: m.name, You: m.id == userID, Owner: m.owner})
	}
	return out, nil
}

// Leave takes the caller out. If they owned it the longest-standing member takes over; the last one out
// closes it. Leaving a league you are not in changes nothing.
func (s *Service) Leave(ctx context.Context, userID int64, id string) error {
	n, err := strconv.ParseInt(id, 10, 64)
	if err != nil || n < 1 {
		return nil
	}
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM league_members WHERE league_id = $1 AND user_id = $2`, n, userID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if err := s.record(ctx, tx, n, actLeft, &userID, nil, ""); err != nil {
			return err
		}
		return s.afterDeparture(ctx, tx, n, userID, nil)
	})
}

// afterDeparture keeps a league owned: when its owner has gone, the longest-standing active member takes
// over, and with nobody left it closes. The caller holds the lock.
func (s *Service) afterDeparture(ctx context.Context, tx pgx.Tx, leagueID, gone int64, actor *int64) error {
	var owner int64
	var closed *time.Time
	if err := tx.QueryRow(ctx, `SELECT owner_id, closed_at FROM leagues WHERE id = $1`, leagueID).Scan(&owner, &closed); err != nil {
		return err
	}
	if closed != nil || owner != gone {
		return nil
	}
	var next int64
	err := tx.QueryRow(ctx, `SELECT m.user_id FROM league_members m JOIN users u ON u.id = m.user_id
		WHERE m.league_id = $1 AND u.status = 'active' ORDER BY m.joined_at, m.user_id LIMIT 1`, leagueID).Scan(&next)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := tx.Exec(ctx, `UPDATE leagues SET closed_at = $2, closed_note = 'Everyone left' WHERE id = $1`, leagueID, s.now()); err != nil {
			return err
		}
		return s.record(ctx, tx, leagueID, actClosed, nil, nil, "Everyone left")
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE leagues SET owner_id = $2 WHERE id = $1`, leagueID, next); err != nil {
		return err
	}
	return s.record(ctx, tx, leagueID, actOwnerChanged, nil, &next, "")
}

// RemoveMember is the owner removing a member, by the member's code.
func (s *Service) RemoveMember(ctx context.Context, userID int64, id, memberCode string) error {
	n, err := parseID(id)
	if err != nil {
		return err
	}
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		l, err := s.league(ctx, tx, userID, n)
		if err != nil {
			return err
		}
		if !l.Owner {
			return httpx.Forbidden("only the owner can remove members")
		}
		target, ok, err := referral.UserByCode(ctx, tx, strings.ToLower(strings.TrimSpace(memberCode)))
		if err != nil {
			return err
		}
		if !ok {
			return httpx.NotFound("member not found")
		}
		if target == userID {
			return conflict("cannot_remove_owner", "the owner can leave, but can't be removed")
		}
		tag, err := tx.Exec(ctx, `DELETE FROM league_members WHERE league_id = $1 AND user_id = $2`, n, target)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.NotFound("member not found")
		}
		return s.record(ctx, tx, n, actRemoved, &userID, &target, "")
	})
}

// Board ranks a league's members like the weekly board. id is a league the caller is in, or "friends".
func (s *Service) Board(ctx context.Context, userID int64, id, period string) ([]BoardRow, error) {
	var ids []int64
	if id == FriendsLeague {
		friends, _, err := s.friendIDs(ctx, userID)
		if err != nil {
			return nil, err
		}
		ids = append(friends, userID)
	} else {
		n, err := parseID(id)
		if err != nil {
			return nil, err
		}
		if _, err := s.league(ctx, s.pool, userID, n); err != nil {
			return nil, err
		}
		ms, err := s.activeMembers(ctx, s.pool, n)
		if err != nil {
			return nil, err
		}
		for _, m := range ms {
			ids = append(ids, m.id)
		}
	}
	st, err := s.questions.BoardFor(ctx, period, ids)
	if err != nil {
		return nil, err
	}
	won := make([]int64, len(st))
	for i, x := range st {
		won[i] = x.UserID
	}
	codes, err := referral.CodesFor(ctx, s.pool, won)
	if err != nil {
		return nil, err
	}
	out := make([]BoardRow, len(st))
	for i, x := range st {
		out[i] = BoardRow{ID: codes[x.UserID], Name: x.Name, Score: x.Score, DaysPlayed: x.DaysPlayed, Rank: x.Rank, Me: x.UserID == userID}
	}
	return out, nil
}

// --- Staff -----------------------------------------------------------------------------------

const adminSelect = `SELECT l.id, l.name, l.owner_id, NULLIF(o.display_name, ''),
		(SELECT count(*) FROM league_members x WHERE x.league_id = l.id), l.created_at, l.closed_at
	FROM leagues l JOIN users o ON o.id = l.owner_id`

func scanAdmin(row pgx.Row) (AdminLeague, error) {
	var l AdminLeague
	var id int64
	if err := row.Scan(&id, &l.Name, &l.OwnerID, &l.OwnerName, &l.MemberCount, &l.CreatedAt, &l.ClosedAt); err != nil {
		return l, err
	}
	l.ID = strconv.FormatInt(id, 10)
	l.Status = "open"
	if l.ClosedAt != nil {
		l.Status = "closed"
	}
	return l, nil
}

func leagueGone() error {
	return httpx.NewError(http.StatusNotFound, "league_not_found", "league not found")
}

type ListQuery struct {
	Q      string
	Status string
	Page   int
}

func (s *Service) AdminList(ctx context.Context, in ListQuery) (*AdminList, error) {
	where, args := []string{"TRUE"}, []any{}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, strings.ReplaceAll(cond, "?", "$"+strconv.Itoa(len(args))))
	}
	switch in.Status {
	case "open":
		where = append(where, "l.closed_at IS NULL")
	case "closed":
		where = append(where, "l.closed_at IS NOT NULL")
	}
	if q := strings.TrimSpace(in.Q); q != "" {
		if n, err := strconv.ParseInt(q, 10, 64); err == nil {
			add("(l.owner_id = ? OR position(lower(?::text) in lower(l.name)) > 0)", n)
		} else {
			add("(position(lower(?) in lower(l.name)) > 0 OR position(lower(?) in lower(o.display_name)) > 0)", q)
		}
	}
	page := max(in.Page, 1)
	cond := strings.Join(where, " AND ")
	out := &AdminList{Leagues: []AdminLeague{}, Page: page}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM leagues l JOIN users o ON o.id = l.owner_id WHERE `+cond, args...).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, adminSelect+` WHERE `+cond+` ORDER BY l.created_at DESC, l.id DESC LIMIT `+strconv.Itoa(httpx.PageSize)+` OFFSET `+strconv.Itoa((page-1)*httpx.PageSize), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		l, err := scanAdmin(rows)
		if err != nil {
			return nil, err
		}
		out.Leagues = append(out.Leagues, l)
	}
	return out, rows.Err()
}

func (s *Service) adminDetail(ctx context.Context, q db.Querier, id int64) (*AdminDetail, error) {
	l, err := scanAdmin(q.QueryRow(ctx, adminSelect+` WHERE l.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, leagueGone()
	}
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, `SELECT m.user_id, NULLIF(u.display_name, ''), m.user_id = $2, m.joined_at
		FROM league_members m JOIN users u ON u.id = m.user_id WHERE m.league_id = $1
		ORDER BY (m.user_id = $2) DESC, m.joined_at, m.user_id`, id, l.OwnerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := &AdminDetail{League: l, Members: []AdminMember{}}
	for rows.Next() {
		var m AdminMember
		var owner bool
		if err := rows.Scan(&m.UserID, &m.Name, &owner, &m.JoinedAt); err != nil {
			return nil, err
		}
		m.Role = "member"
		if owner {
			m.Role = "owner"
		}
		out.Members = append(out.Members, m)
	}
	return out, rows.Err()
}

func (s *Service) AdminGet(ctx context.Context, id int64) (*AdminDetail, error) {
	return s.adminDetail(ctx, s.pool, id)
}

func cleanNote(note string) (string, error) {
	note = strings.TrimSpace(note)
	if note == "" || len([]rune(note)) > maxNote {
		return "", httpx.BadRequest("note_invalid", fmt.Sprintf("write a note of 1 to %d characters", maxNote))
	}
	return note, nil
}

// AdminRemoveMember takes a player out of a league. Admin only. The owner can't be removed.
func (s *Service) AdminRemoveMember(ctx context.Context, actor auth.Principal, id, userID int64, note string) (*AdminDetail, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can remove a member")
	}
	note, err := cleanNote(note)
	if err != nil {
		return nil, err
	}
	var out *AdminDetail
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var owner int64
		if err := tx.QueryRow(ctx, `SELECT owner_id FROM leagues WHERE id = $1`, id).Scan(&owner); errors.Is(err, pgx.ErrNoRows) {
			return leagueGone()
		} else if err != nil {
			return err
		}
		if userID == owner {
			return conflict("owner_cannot_be_removed", "the owner can't be removed; close the league instead")
		}
		tag, err := tx.Exec(ctx, `DELETE FROM league_members WHERE league_id = $1 AND user_id = $2`, id, userID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return conflict("not_a_member", "that player is not in this league")
		}
		if err := s.record(ctx, tx, id, actRemoved, &actor.UserID, &userID, note); err != nil {
			return err
		}
		out, err = s.adminDetail(ctx, tx, id)
		return err
	})
	return out, err
}

// AdminClose closes a league: nobody can join it and its members no longer see it. Admin only.
func (s *Service) AdminClose(ctx context.Context, actor auth.Principal, id int64, note string) (*AdminLeague, error) {
	if !actor.IsAdmin() {
		return nil, httpx.Forbidden("only an admin can close a league")
	}
	note, err := cleanNote(note)
	if err != nil {
		return nil, err
	}
	var out *AdminLeague
	err = db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx); err != nil {
			return err
		}
		var closed *time.Time
		if err := tx.QueryRow(ctx, `SELECT closed_at FROM leagues WHERE id = $1`, id).Scan(&closed); errors.Is(err, pgx.ErrNoRows) {
			return leagueGone()
		} else if err != nil {
			return err
		}
		if closed != nil {
			return conflict("league_closed", "this league is already closed")
		}
		if _, err := tx.Exec(ctx, `UPDATE leagues SET closed_at = $2, closed_note = $3 WHERE id = $1`, id, s.now(), note); err != nil {
			return err
		}
		if err := s.record(ctx, tx, id, actClosed, &actor.UserID, nil, note); err != nil {
			return err
		}
		l, err := scanAdmin(tx.QueryRow(ctx, adminSelect+` WHERE l.id = $1`, id))
		out = &l
		return err
	})
	return out, err
}
