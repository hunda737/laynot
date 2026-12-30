package room

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"laynot/backend/internal/client"
	"laynot/backend/internal/question"
	"laynot/backend/internal/scoring"
)

// Conn is one player's connection. Both methods must return at once: Send queues the message and drops
// the connection when the player is too slow to keep up; Close hangs up after what is queued is sent.
type Conn interface {
	Send(msg []byte)
	Close()
}

// Identity is how the room knows a player.
type Identity struct {
	UserID  int64
	Code    string // the player's public id (their referral code)
	Name    string // what is shown; "Player" when they have not set one
	Named   bool   // the name is the player's own
	Old     bool   // on an older copy of the app, which can't show pictures or name the newest categories
	BuiltIn bool   // on a copy that only has names for the built-in categories
	Device  string // which run of the app is connected; "" from a copy that doesn't say
	Roster  bool   // this connection understands "players" and "countdown" messages
}

// Payout is coins a finished game owes a player. GameID and UserID make the wallet's idempotency key
// (room:<gameId>:<userId>), so paying it twice pays once.
type Payout struct {
	GameID string
	UserID int64
	Coins  int
}

// Deps is what the hub needs from the rest of the server.
type Deps struct {
	// Identity names a player. Called without the hub's lock.
	Identity func(ctx context.Context, userID int64) (Identity, error)
	// Questions picks a game's n questions for a topic. Called without the hub's lock.
	Questions func(ctx context.Context, topic question.LiveTopic, n int) ([]Question, error)
	// Pay credits coins, once per (game, player). Called without the hub's lock.
	Pay func(ctx context.Context, p Payout) error
	// Save keeps an ended game, once per game id. Called without the hub's lock; nil keeps none.
	Save func(ctx context.Context, g GameRecord) error
}

type player struct {
	Identity
	host    bool
	conn    Conn
	compact bool // this connection understands "answered" messages
	left    bool // left or was removed mid-game: kept so the clock doesn't move, but hidden and out of the standings
	answers []*answer
}

type answer struct {
	pick   int
	points int
}

type room struct {
	id        string
	code      string
	hostID    int64
	createdAt time.Time
	startedAt *time.Time
	questions []Question
	max       int // most players, the host included
	topic     question.LiveTopic

	// Changes not yet sent. They go out together on the next tick, so a busy room isn't sent a snapshot
	// for every join and answer: dirty needs a whole snapshot, answered only says who has answered.
	dirty    bool
	answered []string
	// What dirty stands for, for phones that are told only what changed.
	touched  map[int64]bool // players who joined, came back or dropped
	departed []string       // public ids of players who left
	retimed  bool           // the start countdown was set or cancelled
	startsAt time.Time      // when the lobby starts the game by itself; zero when nobody set a countdown

	phase      string
	index      int // -1 in the lobby
	phaseStart time.Time
	phaseEnd   time.Time // zero in the lobby and in final; a question may close later, see closesAt

	players    map[int64]*player
	order      []int64 // join order, so lists are stable
	kicked     map[int64]bool
	lastActive time.Time
	finalAt    time.Time
	recorded   bool // queued for the history
}

type closedRoom struct {
	reason string
	until  time.Time
}

// Hub holds every open room.
type Hub struct {
	mu      sync.Mutex
	now     func() time.Time
	deps    Deps
	rooms   map[string]*room // open rooms by code
	byGame  map[string]*room
	closed  map[string]closedRoom
	pending map[string]Payout // owed coins, keyed by game and player

	unsaved  []*GameRecord // ended games not yet written, oldest first
	toSave   chan struct{} // wakes saveLoop
	stopping bool          // the server is shutting down

	event event
}

func NewHub(deps Deps) *Hub {
	return &Hub{now: time.Now, deps: deps, rooms: map[string]*room{}, byGame: map[string]*room{}, closed: map[string]closedRoom{}, pending: map[string]Payout{}, toSave: make(chan struct{}, 1)}
}

// SetClock replaces the clock (tests only).
func (h *Hub) SetClock(now func() time.Time) { h.now = now }

func ms(t time.Time) int64 { return t.UnixMilli() }

// --- Messages --------------------------------------------------------------------------------

func encode(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		slog.Error("encoding a room message", "err", err)
	}
	return b
}

func errorMsg(code, message string) []byte {
	return encode(map[string]any{"type": "error", "code": code, "message": message})
}

func closedMsg(reason string) []byte {
	return encode(map[string]any{"type": "closed", "reason": reason})
}

var errorText = map[string]string{
	ErrNotFound:        "that room doesn't exist",
	ErrFull:            "this room is full",
	ErrStarted:         "this game has already started",
	ErrKicked:          "you were removed from this room",
	ErrUnauthorized:    "sign in again",
	ErrNotHost:         "only the host can do that",
	ErrNeedPlayers:     fmt.Sprintf("a game needs at least %d players", MinPlayers),
	ErrBadAnswer:       "that isn't a valid answer",
	ErrAlreadyAnswered: "you already answered this question",
	ErrTooLate:         "that question is over",
	ErrBadMessage:      "that message isn't understood",
}

func send(c Conn, code string) { c.Send(errorMsg(code, errorText[code])) }

// --- Looking at a room -----------------------------------------------------------------------

func (r *room) active() []*player {
	out := make([]*player, 0, len(r.order))
	for _, id := range r.order {
		if p := r.players[id]; p != nil && !p.left {
			out = append(out, p)
		}
	}
	return out
}

func (r *room) started() bool { return r.startedAt != nil }

func (r *room) host() *player { return r.players[r.hostID] }

// shown is the last question whose result may be shown: the current one once it is revealed.
func (r *room) shown() int {
	if r.phase == PhaseQuestion {
		return r.index - 1
	}
	return r.index
}

func (p *player) total(upTo int) (points, correct int) {
	for i := 0; i <= upTo && i < len(p.answers); i++ {
		if a := p.answers[i]; a != nil {
			points += a.points
			if a.pick == 0 {
				correct++
			}
		}
	}
	return points, correct
}

// standings is the ranking over the whole game.
func (r *room) standings() []Standing {
	var scores []Score
	for _, p := range r.active() {
		pts, ok := p.total(len(r.questions) - 1)
		scores = append(scores, Score{ID: p.Code, Name: p.Name, Points: pts, Correct: ok})
	}
	return Rank(scores)
}

func (r *room) info() Info {
	host := ""
	if p := r.host(); p != nil {
		host = p.Name
	}
	return Info{Code: r.code, HostName: host, Players: len(r.active()), MaxPlayers: r.max, Phase: r.phase}
}

// view is a player as the others see them. idx is the current question, -1 in the lobby.
func (p *player) view(idx int) PlayerView {
	answered := idx >= 0 && idx < len(p.answers) && p.answers[idx] != nil
	return PlayerView{ID: p.Code, Name: p.Name, Host: p.host, Connected: p.conn != nil, Answered: answered}
}

func (r *room) startsAtServer() *int64 {
	if r.startsAt.IsZero() {
		return nil
	}
	at := ms(r.startsAt)
	return &at
}

// touch notes that a player joined, came back or dropped. The others hear on the next tick.
func (r *room) touch(p *player) {
	if r.touched == nil {
		r.touched = map[int64]bool{}
	}
	r.touched[p.UserID] = true
	r.dirty = true
}

func (r *room) snapshot(p *player, now time.Time) Snapshot {
	s := Snapshot{Type: "state", Code: r.code, GameID: r.id, You: p.Code, MaxPlayers: r.max, Phase: r.phase, Index: r.index,
		Total: len(r.questions), StartedAtServer: ms(r.phaseStart), ServerNow: ms(now), Players: []PlayerView{}, Yours: []*YourAnswer{}}
	if h := r.host(); h != nil {
		s.HostID = h.Code
	}
	topic := r.topic
	if !p.host {
		topic.PoolID, topic.PoolIDs = 0, nil // pool names and numbers are for staff
	}
	if client.Label(topic.Category, p.Old, p.BuiltIn) != topic.Category {
		topic.Category = "" // one this copy has no name for
	}
	if !topic.Empty() {
		s.Topic = &topic
	}
	if r.phase == PhaseLobby {
		s.StartedAtServer = ms(r.createdAt)
		s.StartsAtServer = r.startsAtServer()
	}
	if r.phase == PhaseFinal {
		s.Index = len(r.questions) - 1
	}
	if r.phase != PhaseLobby && r.phase != PhaseFinal {
		q := r.questions[r.index]
		q.Category = client.Label(q.Category, p.Old, p.BuiltIn)
		s.Question = &q
		end := ms(r.phaseEnd)
		s.EndsAtServer = &end
	}
	idx := s.Index
	for _, q := range r.active() {
		s.Players = append(s.Players, q.view(idx))
	}
	for i := 0; i <= idx; i++ {
		var y *YourAnswer
		if a := p.answers[i]; a != nil {
			pick := a.pick
			y = &YourAnswer{Pick: &pick}
			if !(r.phase == PhaseQuestion && i == idx) { // points for the question in progress stay hidden until the reveal
				pts := a.points
				y.Points = &pts
			}
		}
		s.Yours = append(s.Yours, y)
	}
	if r.phase == PhaseFinal {
		s.Standings = r.standings()
		for _, st := range s.Standings {
			if st.ID == p.Code {
				c := Coins(st.Correct, st.Rank)
				s.Coins = &c
			}
		}
	}
	if r.phase == PhaseReveal {
		var picks []int
		for _, q := range r.active() {
			if a := q.answers[idx]; a != nil {
				picks = append(picks, a.pick)
			}
		}
		s.Picks = Picks(picks, len(r.active()))
	}
	return s
}

// settled forgets the changes that were waiting: everyone has been told.
func (r *room) settled() {
	r.dirty, r.answered, r.touched, r.departed, r.retimed = false, nil, nil, nil, false
}

// broadcast sends everyone the room as it is now, which covers anything still waiting.
func (r *room) broadcast(now time.Time) {
	r.settled()
	for _, p := range r.active() {
		if p.conn != nil {
			p.conn.Send(encode(r.snapshot(p, now)))
		}
	}
}

// flushChanges sends what has waited since the last tick. In a room of 200 the player list is most of a
// snapshot, so a phone that understands it is sent only the players who changed; the rest get a whole snapshot.
func (r *room) flushChanges(now time.Time) {
	if !r.dirty && len(r.answered) == 0 {
		return
	}
	var answers, roster [][]byte
	if len(r.answered) > 0 {
		answers = append(answers, encode(map[string]any{"type": "answered", "index": r.index, "ids": r.answered}))
	}
	if len(r.touched) > 0 || len(r.departed) > 0 {
		m := PlayersMessage{Type: "players", Set: []PlayerView{}, Left: r.departed}
		if m.Left == nil {
			m.Left = []string{}
		}
		for _, p := range r.active() { // join order, which is the order the phones list them in
			if r.touched[p.UserID] {
				m.Set = append(m.Set, p.view(r.index))
			}
		}
		roster = append(roster, encode(m))
	}
	if r.retimed {
		roster = append(roster, encode(map[string]any{"type": "countdown", "startsAtServer": r.startsAtServer(), "serverNow": ms(now)}))
	}
	roster = append(roster, answers...)
	dirty := r.dirty
	r.settled()
	for _, p := range r.active() {
		var msgs [][]byte
		switch {
		case p.conn == nil:
			continue
		case p.Roster:
			msgs = roster
		case p.compact && !dirty:
			msgs = answers
		default:
			msgs = [][]byte{encode(r.snapshot(p, now))}
		}
		for _, m := range msgs {
			p.conn.Send(m)
		}
	}
}

// --- The clock -------------------------------------------------------------------------------

// allAnswered is true when every player still in the game has answered the current question. A player
// who has dropped counts as not answered, so the question runs its full time unless they answer; a
// player who has left is not in the game.
func (r *room) allAnswered() bool {
	act := r.active()
	if len(act) == 0 {
		return false
	}
	for _, p := range act {
		if p.answers[r.index] == nil {
			return false
		}
	}
	return true
}

// closesAt is when the current phase gives way to the next. A question someone hasn't answered stays open
// for LateAnswerMs after its time, for answers still on their way. Nothing is revealed until it closes.
func (r *room) closesAt() time.Time {
	if r.phase == PhaseQuestion && !r.allAnswered() {
		return r.phaseEnd.Add(LateAnswerMs * time.Millisecond)
	}
	return r.phaseEnd
}

// endEarly ends the current question now when everyone has answered, whether its time is still running or
// it is waiting for late answers.
func (r *room) endEarly(now time.Time) {
	if r.phase == PhaseQuestion && r.allAnswered() {
		r.phaseEnd = now
	}
}

func (r *room) enter(phase string, index int, start time.Time, length time.Duration) {
	r.phase, r.index, r.phaseStart = phase, index, start
	r.phaseEnd = time.Time{}
	if length > 0 {
		r.phaseEnd = start.Add(length)
	}
}

// advance moves the room through every phase that is over at now, and sends everyone the new one. It
// reports whether anything changed.
// Each phase starts when the last one was due to close, so a late tick does not stretch the game.
func (h *Hub) advance(r *room, now time.Time) bool {
	if !r.started() && !r.startsAt.IsZero() && !now.Before(r.startsAt) {
		if len(r.active()) >= MinPlayers {
			r.begin(now) // from now, not from zero, so nobody loses time on the first question
			return true
		}
		r.setCountdown(time.Time{})
		if p := r.host(); p != nil && p.conn != nil {
			send(p.conn, ErrNeedPlayers)
		}
	}
	changed := false
	for r.started() && r.phase != PhaseLobby && r.phase != PhaseFinal && !now.Before(r.closesAt()) {
		changed = true
		over := r.closesAt()
		switch r.phase {
		case PhaseQuestion:
			r.enter(PhaseReveal, r.index, over, RevealMs*time.Millisecond)
		case PhaseReveal:
			if r.index+1 < len(r.questions) {
				r.enter(PhaseQuestion, r.index+1, over, QuestionMs*time.Millisecond)
			} else {
				r.enter(PhaseFinal, r.index, over, 0)
				r.finalAt = r.phaseStart
				h.owe(r)
				h.record(r, EndFinished, r.finalAt)
			}
		}
	}
	if changed {
		r.broadcast(now)
	}
	return changed
}

// owe records what a finished game pays each player who is still in it. The wallet is paid later, outside
// the lock, by flush.
func (h *Hub) owe(r *room) {
	for _, st := range r.standings() {
		var p *player
		for _, q := range r.active() {
			if q.Code == st.ID {
				p = q
			}
		}
		if p == nil {
			continue
		}
		if c := Coins(st.Correct, st.Rank); c > 0 {
			h.pending[r.id+":"+strconv.FormatInt(p.UserID, 10)] = Payout{GameID: r.id, UserID: p.UserID, Coins: c}
		}
	}
}

// --- Closing ---------------------------------------------------------------------------------

func (h *Hub) closeRoom(r *room, reason string, now time.Time) {
	if h.rooms[r.code] != r {
		return
	}
	switch { // a game that reached the end is already recorded
	case reason == CloseAdmin:
		h.record(r, EndClosed, now)
	case h.stopping:
		h.record(r, EndShutdown, now)
	default:
		h.record(r, EndAbandoned, now)
	}
	delete(h.rooms, r.code)
	delete(h.byGame, r.id)
	h.eventRoomClosed(r, reason)
	h.closed[r.code] = closedRoom{reason: reason, until: now.Add(ClosedMemory)}
	for _, p := range r.players {
		if p.conn != nil {
			p.conn.Send(closedMsg(reason))
			p.conn.Close()
			p.conn = nil
		}
	}
}

// --- Creating and looking up -----------------------------------------------------------------

type Refusal struct{ Code string }

func (e Refusal) Error() string { return e.Code }

// ErrRoomLimit is returned by Create when the host already has MaxHosting open rooms.
var ErrRoomLimit = Refusal{"room_limit"}

// ErrNoCodes is returned by Create when every code is taken.
var ErrNoCodes = Refusal{"no_codes"}

func (h *Hub) newCode(now time.Time) (string, bool) {
	free := func(code string) bool { _, open := h.rooms[code]; return !open }
	fresh := func(code string) bool { c, ok := h.closed[code]; return !ok || !now.Before(c.until) }
	for range 200 { // prefer a code nobody has just been told is closed
		code := strconv.Itoa(1000 + rand.IntN(9000))
		if free(code) && fresh(code) {
			return code, true
		}
	}
	for code := 1000; code <= 9999; code++ {
		if c := strconv.Itoa(code); free(c) {
			return c, true
		}
	}
	return "", false
}

// CreateOptions is what a new room is opened with. The zero value is the largest room, on the active pool.
type CreateOptions struct {
	MaxPlayers int
	Questions  int // how many the game has; 0 means DefaultQuestions
	Topic      question.LiveTopic
}

// hosting is how many open rooms a player hosts. It is called with the hub's lock held.
func (h *Hub) hosting(userID int64) int {
	n := 0
	for _, r := range h.rooms {
		if r.hostID == userID {
			n++
		}
	}
	return n
}

// Create opens a room with the caller as host and first player.
func (h *Hub) Create(ctx context.Context, hostID int64, opts CreateOptions) (Info, error) {
	if opts.MaxPlayers <= 0 || opts.MaxPlayers > MaxPlayers {
		opts.MaxPlayers = MaxPlayers
	}
	if opts.Questions <= 0 {
		opts.Questions = DefaultQuestions
	}
	id, err := h.deps.Identity(ctx, hostID)
	if err != nil {
		return Info{}, err
	}
	// Checked before the questions are drawn too, because drawing them uses them up.
	h.mu.Lock()
	full := h.hosting(hostID) >= MaxHosting
	h.mu.Unlock()
	if full {
		return Info{}, ErrRoomLimit
	}
	opts.Topic = opts.Topic.Normal()
	qs, err := h.deps.Questions(ctx, opts.Topic, opts.Questions)
	if err != nil {
		return Info{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	if h.hosting(hostID) >= MaxHosting {
		return Info{}, ErrRoomLimit
	}
	code, ok := h.newCode(now)
	if !ok {
		return Info{}, ErrNoCodes
	}
	r := &room{
		id: fmt.Sprintf("%s-%s", code, strconv.FormatInt(now.UnixMilli(), 36)), code: code, hostID: hostID, createdAt: now, questions: qs, max: opts.MaxPlayers, topic: opts.Topic,
		phase: PhaseLobby, index: -1, players: map[int64]*player{}, kicked: map[int64]bool{}, lastActive: now,
	}
	r.add(id, true)
	h.rooms[code], h.byGame[r.id] = r, r
	h.carryEvent(r)
	return r.info(), nil
}

func (r *room) add(id Identity, host bool) *player {
	p := &player{Identity: id, host: host, answers: make([]*answer, len(r.questions))}
	r.players[id.UserID] = p
	r.order = append(r.order, id.UserID)
	return p
}

func (r *room) hasPictures() bool {
	return slices.ContainsFunc(r.questions, func(q Question) bool { return q.Picture != "" })
}

// HasPictures reports whether an open room asks a picture question.
func (h *Hub) HasPictures(code string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[code]
	return r != nil && r.hasPictures()
}

// Lookup describes a room without joining it. code is "" when the room can be joined or the caller is
// already in it; otherwise it is why not: ErrNotFound, ErrFull, ErrStarted, ErrKicked, or closed (the
// room has closed recently).
func (h *Hub) Lookup(code string, userID int64) (info Info, refusal string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	r := h.rooms[code]
	if r == nil {
		if c, ok := h.closed[code]; ok && now.Before(c.until) {
			return Info{}, "closed"
		}
		return Info{}, ErrNotFound
	}
	h.advance(r, now)
	info = r.info()
	if p := r.players[userID]; p != nil && !p.left {
		return info, ""
	}
	switch {
	case r.kicked[userID]:
		return info, ErrKicked
	case r.started():
		return info, ErrStarted
	case len(r.active()) >= r.max:
		return info, ErrFull
	}
	return info, ""
}

// --- Connections -----------------------------------------------------------------------------

// Attach joins a player to a room, or resumes their place, over conn. On a refusal it sends the error (or
// the room's closing) to conn and returns false; the caller then hangs up.
func (h *Hub) Attach(code string, id Identity, conn Conn, compact bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	r := h.rooms[code]
	if r == nil {
		if c, ok := h.closed[code]; ok && now.Before(c.until) {
			conn.Send(closedMsg(c.reason))
		} else {
			send(conn, ErrNotFound)
		}
		return false
	}
	h.advance(r, now)
	p := r.players[id.UserID]
	switch {
	case id.Old && r.hasPictures():
		send(conn, ErrNotFound) // the one refusal every older app ends on; its lookup already said "closed"
		return false
	case r.kicked[id.UserID]:
		send(conn, ErrKicked)
		return false
	case p == nil || p.left:
		switch {
		case r.started():
			send(conn, ErrStarted)
			return false
		case len(r.active()) >= r.max:
			send(conn, ErrFull)
			return false
		}
		p = r.add(id, false)
	}
	if p.conn != nil && p.conn != conn { // a second connection by the same player replaces the first
		// A phone coming back before its old connection has died is not told: it is the one now playing.
		if id.Device == "" || id.Device != p.Device {
			p.conn.Send(closedMsg(CloseReplaced))
		}
		p.conn.Close()
	}
	p.conn, p.compact = conn, compact
	p.Name, p.Old, p.BuiltIn, p.Device, p.Roster = id.Name, id.Old, id.BuiltIn, id.Device, id.Roster
	if !r.started() {
		r.lastActive = now
	}
	conn.Send(encode(r.snapshot(p, now)))
	r.touch(p) // the others hear on the next tick
	return true
}

// Detach notes that a connection has gone. The player keeps their place and shows as not connected.
func (h *Hub) Detach(code string, userID int64, conn Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[code]
	if r == nil {
		return
	}
	if p := r.players[userID]; p != nil && p.conn == conn {
		p.conn = nil
		r.touch(p)
	}
}

// ClientMessage is a message from a player after joining.
type ClientMessage struct {
	Type     string  `json:"type"`
	Index    *int    `json:"index"`
	Pick     *int    `json:"pick"`
	ClientMs float64 `json:"clientMs"`
	PlayerID string  `json:"playerId"`
	Seconds  *int    `json:"seconds"` // countdown: how long until the game starts; 0 cancels it
	ID       int     `json:"id"`      // ping: sent back, so the phone can tell its pings apart
}

// Handle applies one message from a player's current connection.
func (h *Hub) Handle(code string, userID int64, conn Conn, m ClientMessage) {
	if m.Type == "ping" { // measures the phone's connection, so it doesn't wait for the lock
		conn.Send(encode(map[string]any{"type": "pong", "id": m.ID, "serverNow": ms(h.now())}))
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	r := h.rooms[code]
	if r == nil {
		return
	}
	p := r.players[userID]
	if p == nil || p.left || p.conn != conn { // not theirs any more: replaced, removed or closed
		return
	}
	h.advance(r, now)
	switch m.Type {
	case "start":
		h.start(r, p, conn, now)
	case "countdown":
		h.countdown(r, p, conn, m, now)
	case "answer":
		h.answer(r, p, conn, m, now)
	case "kick":
		h.kick(r, p, conn, m.PlayerID, now)
	case "leave":
		h.leave(r, p, now)
	case "join": // already joined: a fresh snapshot is the answer
		conn.Send(encode(r.snapshot(p, now)))
	default:
		send(conn, ErrBadMessage)
	}
}

func (h *Hub) start(r *room, p *player, conn Conn, now time.Time) {
	switch {
	case !p.host:
		send(conn, ErrNotHost)
	case r.started():
		conn.Send(encode(r.snapshot(p, now)))
	case len(r.active()) < MinPlayers:
		send(conn, ErrNeedPlayers)
	default:
		r.begin(now)
	}
}

// begin starts the game with whoever is in the room, and sends everyone the first question.
func (r *room) begin(now time.Time) {
	r.startedAt = &now
	r.lastActive = now
	r.startsAt = time.Time{}
	r.enter(PhaseQuestion, 0, now, QuestionMs*time.Millisecond)
	r.broadcast(now)
}

func (r *room) setCountdown(at time.Time) {
	r.startsAt = at
	r.retimed, r.dirty = true, true
}

// countdown sets, replaces or cancels the time at which the game starts by itself. It keeps running if the
// host's phone drops, and the host can still start sooner.
func (h *Hub) countdown(r *room, p *player, conn Conn, m ClientMessage, now time.Time) {
	switch {
	case !p.host:
		send(conn, ErrNotHost)
	case r.started():
		conn.Send(encode(r.snapshot(p, now)))
	case m.Seconds != nil && *m.Seconds == 0:
		r.setCountdown(time.Time{})
	case m.Seconds == nil || *m.Seconds < MinCountdown || *m.Seconds > MaxCountdown:
		send(conn, ErrBadMessage)
	default:
		r.lastActive = now
		r.setCountdown(now.Add(time.Duration(*m.Seconds) * time.Second))
	}
}

func (h *Hub) answer(r *room, p *player, conn Conn, m ClientMessage, now time.Time) {
	if m.Index == nil || *m.Index < 0 || *m.Index >= len(r.questions) || m.Pick == nil || *m.Pick < 0 || *m.Pick > 3 {
		send(conn, ErrBadAnswer)
		return
	}
	if r.phase != PhaseQuestion || *m.Index != r.index {
		send(conn, ErrTooLate)
		return
	}
	if p.answers[r.index] != nil {
		send(conn, ErrAlreadyAnswered)
		return
	}
	elapsed := int(now.Sub(r.phaseStart).Milliseconds())
	client := elapsed
	if m.ClientMs >= 0 && m.ClientMs < 1e9 { // NaN fails both comparisons, so it falls back to the server's time
		client = int(m.ClientMs)
	}
	if elapsed > QuestionMs && client > QuestionMs { // waiting for late answers, and this one was tapped after time
		send(conn, ErrTooLate)
		return
	}
	pick := *m.Pick
	_, pts := scoring.Points(&pick, AnswerMs(client, elapsed))
	p.answers[r.index] = &answer{pick: pick, points: pts}
	r.endEarly(now)
	if h.advance(r, now) { // the last answer: everyone has had the reveal
		return
	}
	conn.Send(encode(r.snapshot(p, now)))
	r.answered = append(r.answered, p.Code)
}

// removeLobby takes a player out of a lobby entirely.
func (r *room) removeLobby(userID int64) {
	delete(r.players, userID)
	r.order = slices.DeleteFunc(r.order, func(id int64) bool { return id == userID })
}

func (h *Hub) kick(r *room, p *player, conn Conn, target string, now time.Time) {
	if !p.host {
		send(conn, ErrNotHost)
		return
	}
	if r.started() {
		return // the host can only remove players from the lobby
	}
	for _, q := range r.active() {
		if q.Code == target && q != p {
			h.remove(r, q, "host", now)
			return
		}
	}
}

// remove takes a player out of the room and bars them from coming back.
func (h *Hub) remove(r *room, q *player, by string, now time.Time) {
	r.kicked[q.UserID] = true
	if q.conn != nil {
		q.conn.Send(encode(map[string]any{"type": "kicked", "by": by}))
		q.conn.Close()
		q.conn = nil
	}
	h.depart(r, q, now)
	r.flushChanges(now)
}

// depart removes a player: from the lobby entirely, mid-game from the standings (the others are not
// held up), and closes the room when nobody is left.
func (h *Hub) depart(r *room, q *player, now time.Time) {
	if r.started() {
		q.left = true
	} else {
		r.removeLobby(q.UserID)
	}
	r.lastActive = now
	delete(r.touched, q.UserID)
	r.departed = append(r.departed, q.Code)
	if len(r.active()) == 0 {
		h.closeRoom(r, CloseExpired, now)
		return
	}
	r.endEarly(now)
	if !h.advance(r, now) {
		r.dirty = true
	}
}

func (h *Hub) leave(r *room, p *player, now time.Time) {
	switch {
	case r.phase == PhaseFinal: // after the end, leaving is only a disconnect
		if p.conn != nil {
			p.conn.Close()
			p.conn = nil
		}
		r.touch(p)
	case !r.started() && p.host: // a host who leaves the lobby closes the room for everyone
		h.closeRoom(r, CloseHostLeft, now)
	default:
		if p.conn != nil {
			p.conn.Close()
			p.conn = nil
		}
		h.depart(r, p, now)
	}
}

// --- Ticking ---------------------------------------------------------------------------------

// Tick moves every room on: phases whose time is up, idle lobbies, finished rooms past their linger, and
// owed coins. The server calls it a few times a second.
func (h *Hub) Tick(ctx context.Context) {
	h.mu.Lock()
	now := h.now()
	for code, c := range h.closed {
		if !now.Before(c.until) {
			delete(h.closed, code)
		}
	}
	for _, r := range slices.Collect(mapValues(h.rooms)) {
		switch {
		case r.phase == PhaseFinal && now.Sub(r.finalAt) >= FinalLinger:
			h.closeRoom(r, CloseExpired, now)
		case !r.started() && now.Sub(r.lastActive) >= LobbyIdle:
			h.closeRoom(r, CloseExpired, now)
		default:
			if !h.advance(r, now) {
				r.flushChanges(now)
			}
		}
	}
	h.mu.Unlock()
	h.flush(ctx)
}

func mapValues[K comparable, V any](m map[K]V) func(yield func(V) bool) {
	return func(yield func(V) bool) {
		for _, v := range m {
			if !yield(v) {
				return
			}
		}
	}
}

// flush pays what is owed. A payment that fails stays owed and is tried again on the next tick.
func (h *Hub) flush(ctx context.Context) {
	h.mu.Lock()
	var owed []Payout
	for _, p := range h.pending {
		owed = append(owed, p)
	}
	h.mu.Unlock()
	for _, p := range owed {
		if err := h.deps.Pay(ctx, p); err != nil {
			if ctx.Err() == nil {
				slog.Error("paying live room coins", "game", p.GameID, "user", p.UserID, "err", err)
			}
			continue
		}
		h.mu.Lock()
		delete(h.pending, p.GameID+":"+strconv.FormatInt(p.UserID, 10))
		h.mu.Unlock()
	}
}

// Owed is how many payouts are waiting (tests and monitoring).
func (h *Hub) Owed() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.pending)
}

// Run ticks until ctx ends, then closes every room and saves what it can of their games.
func (h *Hub) Run(ctx context.Context) {
	saving := make(chan struct{})
	go func() {
		defer close(saving)
		h.saveLoop(ctx)
	}()
	t := time.NewTicker(250 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			h.CloseAll()
			<-saving
			last, cancel := context.WithTimeout(context.Background(), saveTimeout)
			defer cancel()
			h.SaveHistory(last)
			return
		case <-t.C:
			h.Tick(ctx)
		}
	}
}

// CloseAll hangs up on everyone, for shutdown. Hijacked connections are not closed by the HTTP server.
func (h *Hub) CloseAll() {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	h.stopping = true
	for _, r := range slices.Collect(mapValues(h.rooms)) {
		h.closeRoom(r, CloseExpired, now)
	}
}

// --- Staff -----------------------------------------------------------------------------------

func (r *room) admin() AdminRoom {
	a := AdminRoom{ID: r.id, Code: r.code, HostID: r.hostID, Phase: r.phase, Index: r.index, Total: len(r.questions),
		Players: len(r.active()), MaxPlayers: r.max, CreatedAt: r.createdAt, StartedAt: r.startedAt}
	if p := r.host(); p != nil && p.Named {
		n := p.Name
		a.HostName = &n
	}
	return a
}

// List is the open rooms, newest first.
func (h *Hub) List() []AdminRoom {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	out := []AdminRoom{}
	for _, r := range h.rooms {
		h.advance(r, now)
		out = append(out, r.admin())
	}
	slices.SortFunc(out, func(a, b AdminRoom) int {
		if c := b.CreatedAt.Compare(a.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(b.ID, a.ID)
	})
	return out
}

func (h *Hub) detail(r *room, now time.Time) AdminDetail {
	h.advance(r, now)
	d := AdminDetail{Room: r.admin(), Players: []AdminPlayer{}}
	for _, p := range r.active() {
		ap := AdminPlayer{UserID: p.UserID, Host: p.host, Connected: p.conn != nil}
		if p.Named {
			n := p.Name
			ap.Name = &n
		}
		if r.started() {
			pts, ok := p.total(r.shown())
			ap.Score, ap.Correct = &pts, &ok
		}
		d.Players = append(d.Players, ap)
	}
	if r.started() { // highest score first; the list is in join order, which a tie keeps
		slices.SortStableFunc(d.Players, func(a, b AdminPlayer) int {
			return cmp.Or(cmp.Compare(*b.Score, *a.Score), cmp.Compare(*b.Correct, *a.Correct))
		})
	}
	return d
}

// Detail is one open room by game id. It is false once the room has closed.
func (h *Hub) Detail(id string) (AdminDetail, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.byGame[id]
	if r == nil {
		return AdminDetail{}, false
	}
	return h.detail(r, h.now()), true
}

// Close ends a room for everyone. The game pays nothing. It is false when there is no such open room.
func (h *Hub) Close(id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.byGame[id]
	if r == nil {
		return false
	}
	h.closeRoom(r, CloseAdmin, h.now())
	return true
}

// ErrHostKick is returned by Kick for the host, who can't be removed (close the room instead).
var ErrHostKick = Refusal{"host_cannot_be_removed"}

// Kick removes a player in any phase and bars them from the room. found is false when the room is gone
// or the player isn't in it. The room is returned as it is afterwards (nil when removing the player
// emptied and closed it).
func (h *Hub) Kick(id string, userID int64) (detail *AdminDetail, found bool, err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.byGame[id]
	if r == nil {
		return nil, false, nil
	}
	now := h.now()
	h.advance(r, now)
	p := r.players[userID]
	if p == nil || p.left {
		return nil, false, nil
	}
	if p.host {
		return nil, true, ErrHostKick
	}
	h.remove(r, p, "admin", now)
	if h.rooms[r.code] != r {
		return nil, true, nil
	}
	d := h.detail(r, now)
	return &d, true, nil
}
