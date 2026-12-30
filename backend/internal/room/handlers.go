package room

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/client"
	"laynot/backend/internal/httpx"
	"laynot/backend/internal/question"
)

// Authenticate turns the access token from a socket's first message into an active player, or an error.
type Authenticate func(ctx context.Context, token string) (userID int64, err error)

type Handlers struct {
	hub     *Hub
	auth    Authenticate
	origins []string
	pool    *pgxpool.Pool
	bank    *question.Service
	link    string // the event link, or "" when TG_BOT and TG_APP aren't set
}

// NewHandlers wires the routes. origins are the browser origins allowed to open the socket (the same list
// as CORS; "*" allows any). link is the permanent link to the event room.
func NewHandlers(hub *Hub, authenticate Authenticate, origins []string, pool *pgxpool.Pool, bank *question.Service, link string) *Handlers {
	return &Handlers{hub: hub, auth: authenticate, origins: origins, pool: pool, bank: bank, link: link}
}

// Mount registers the routes. The socket authenticates itself with its first message, because a browser
// can't set headers on a WebSocket. Staff reads are open to editors; changes are admin only.
func (h *Handlers) Mount(mux *http.ServeMux, requireUser, requireEditor, requireAdmin func(http.Handler) http.Handler) {
	user := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(httpx.Handle(fn))) }
	editor := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(requireEditor(httpx.Handle(fn)))) }
	admin := func(p string, fn httpx.HandlerFunc) { mux.Handle(p, requireUser(requireAdmin(httpx.Handle(fn)))) }

	user("POST /v1/rooms", h.create)
	user("GET /v1/rooms/options", h.options)
	admin("GET /v1/rooms/pool-count", h.poolCount)
	user("GET /v1/rooms/{code}", h.lookup)
	mux.HandleFunc("GET /v1/rooms/{code}/live", h.live)
	user("GET /v1/event-room", h.eventRoom)

	editor("GET /v1/admin/event-room", h.adminEvent)
	admin("PUT /v1/admin/event-room", h.putEvent)

	editor("GET /v1/admin/live-rooms/settings", h.getSettings)
	admin("PUT /v1/admin/live-rooms/settings", h.putSettings)
	editor("GET /v1/admin/rooms", h.adminList)
	editor("GET /v1/admin/rooms/{id}", h.adminGet)
	editor("GET /v1/admin/room-history", h.historyList)
	editor("GET /v1/admin/room-history/{id}", h.historyGet)
	admin("POST /v1/admin/rooms/{id}/close", h.adminClose)
	admin("POST /v1/admin/rooms/{id}/players/{userId}/kick", h.adminKick)
}

func me(r *http.Request) int64 { return auth.MustPrincipal(r.Context()).UserID }

var errAdminOnly = httpx.NewError(http.StatusForbidden, "rooms_admin_only", "only an admin can open a live room")

type createBody struct {
	MaxPlayers *int    `json:"maxPlayers"`
	Questions  *int    `json:"questions"`
	PoolID     *int64  `json:"poolId"` // one pool, as older apps send it
	PoolIDs    []int64 `json:"poolIds"`
	Category   string  `json:"category"`
}

// create opens a room. Who may, how large it is and how long its game is come from the settings. Only an admin
// chooses the size, length and topic. The role is read from the database on every request, so the app can't claim it.
func (h *Handlers) create(w http.ResponseWriter, r *http.Request) error {
	var body createBody
	if err := httpx.DecodeOptional(r, &body); err != nil {
		return err
	}
	st, err := LoadSettings(r.Context(), h.pool)
	if err != nil {
		return err
	}
	isAdmin := auth.MustPrincipal(r.Context()).IsAdmin()
	if !isAdmin {
		if st.Creators != CreatorsEveryone {
			return errAdminOnly
		}
		if body.MaxPlayers != nil || body.Questions != nil || body.PoolID != nil || len(body.PoolIDs) > 0 || body.Category != "" {
			return httpx.Forbidden("only an admin can choose a room's size, length or topic")
		}
	}
	opts := CreateOptions{MaxPlayers: st.MaxPlayers, Questions: st.Questions, Topic: question.LiveTopic{PoolIDs: body.PoolIDs, Category: body.Category}}
	if body.MaxPlayers != nil {
		if *body.MaxPlayers < MinPlayers || *body.MaxPlayers > st.MaxPlayers {
			return httpx.BadRequest("max_players_invalid", fmt.Sprintf("a room holds %d to %d players", MinPlayers, st.MaxPlayers))
		}
		opts.MaxPlayers = *body.MaxPlayers
	}
	if body.Questions != nil {
		if *body.Questions < MinQuestions || *body.Questions > MaxQuestions {
			return httpx.BadRequest("questions_invalid", fmt.Sprintf("a game has %d to %d questions", MinQuestions, MaxQuestions))
		}
		opts.Questions = *body.Questions
	}
	if body.PoolID != nil {
		if *body.PoolID < 1 {
			return httpx.BadRequest("topic_invalid", "that topic doesn't exist")
		}
		opts.Topic.PoolID = *body.PoolID
	}
	info, err := h.hub.Create(r.Context(), me(r), opts)
	var ref Refusal
	switch {
	case errors.As(err, &ref) && ref == ErrRoomLimit:
		return httpx.Conflict("room_limit", "you already have rooms open; close one first")
	case errors.As(err, &ref):
		return httpx.NewError(http.StatusServiceUnavailable, ref.Code, "no room codes are free right now")
	case err != nil:
		return err
	}
	httpx.WriteJSON(w, http.StatusCreated, info)
	return nil
}

type topicPool struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Active bool   `json:"active"`
	Usable int    `json:"usable"`
	question.PoolCount
}

type topicCategory struct {
	ID     string             `json:"id"`
	Name   question.Localized `json:"name"`
	Usable int                `json:"usable"`
}

// options tells the app whether this player may open a room, and gives an admin what there is to choose from.
func (h *Handlers) options(w http.ResponseWriter, r *http.Request) error {
	st, err := LoadSettings(r.Context(), h.pool)
	if err != nil {
		return err
	}
	isAdmin := auth.MustPrincipal(r.Context()).IsAdmin()
	out := struct {
		CanCreate  bool `json:"canCreate"`
		CanChoose  bool `json:"canChoose"`
		MinPlayers int  `json:"minPlayers"`
		MaxPlayers int  `json:"maxPlayers"`
		// Questions is how many a game has unless the host chooses: a topic with fewer is filled up.
		Questions    int             `json:"questions"`
		MinQuestions int             `json:"minQuestions"`
		MaxQuestions int             `json:"maxQuestions"`
		Pools        []topicPool     `json:"pools"`
		Categories   []topicCategory `json:"categories"`
	}{CanCreate: isAdmin || st.Creators == CreatorsEveryone, CanChoose: isAdmin, MinPlayers: MinPlayers,
		MaxPlayers: st.MaxPlayers, Questions: st.Questions, MinQuestions: st.MinQuestions, MaxQuestions: st.MaxQuestions, Pools: []topicPool{}, Categories: []topicCategory{}}
	if isAdmin {
		pools, err := h.bank.Pools(r.Context())
		if err != nil {
			return err
		}
		for _, p := range pools {
			out.Pools = append(out.Pools, topicPool{p.ID, p.Name, p.Active, p.Usable, question.PoolCount{Total: p.Total, Left: p.Left}})
		}
		cats, err := h.bank.Categories(r.Context())
		if err != nil {
			return err
		}
		for _, c := range cats {
			if !c.Hidden {
				out.Categories = append(out.Categories, topicCategory{c.ID, c.Name, c.Servable})
			}
		}
	}
	return httpx.OK(w, out)
}

// poolCount tells an admin how much of some pools together is unplayed: ?pools=1,2.
func (h *Handlers) poolCount(w http.ResponseWriter, r *http.Request) error {
	var pools []int64
	for _, s := range strings.Split(r.URL.Query().Get("pools"), ",") {
		id, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			return httpx.BadRequest("topic_invalid", "pools must be a list of pool ids")
		}
		pools = append(pools, id)
	}
	n, err := h.bank.CountPools(r.Context(), pools)
	if err != nil {
		return err
	}
	return httpx.OK(w, n)
}

func (h *Handlers) getSettings(w http.ResponseWriter, r *http.Request) error {
	st, err := LoadSettings(r.Context(), h.pool)
	if err != nil {
		return err
	}
	return httpx.OK(w, st)
}

func (h *Handlers) putSettings(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		Creators   string `json:"creators"`
		MaxPlayers int    `json:"maxPlayers"`
		Questions  *int   `json:"questions"` // left out: stays as it is
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	if body.Questions == nil {
		st, err := LoadSettings(r.Context(), h.pool)
		if err != nil {
			return err
		}
		body.Questions = &st.Questions
	}
	if err := saveSettings(r.Context(), h.pool, me(r), body.Creators, body.MaxPlayers, *body.Questions, h.hub.now()); err != nil {
		return err
	}
	return h.getSettings(w, r)
}

func (h *Handlers) lookup(w http.ResponseWriter, r *http.Request) error {
	if !client.Current(r.Context()) && h.hub.HasPictures(r.PathValue("code")) {
		return client.ErrUpdate()
	}
	info, refusal := h.hub.Lookup(r.PathValue("code"), me(r))
	switch refusal {
	case "":
		return httpx.OK(w, info)
	case ErrNotFound:
		return httpx.NewError(http.StatusNotFound, ErrNotFound, "room not found")
	case "closed":
		return httpx.NewError(http.StatusGone, "room_closed", "this room has closed")
	case ErrFull:
		return httpx.Conflict("full", "this room is full")
	case ErrStarted:
		return httpx.Conflict("started", "this game has already started")
	default: // kicked
		return httpx.Conflict(refusal, errorText[refusal])
	}
}

// --- The socket ------------------------------------------------------------------------------

// IsSocket reports whether a request is opening a room's socket.
func IsSocket(r *http.Request) bool {
	return r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/v1/rooms/") && strings.HasSuffix(r.URL.Path, "/live") &&
		strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

type wsConn struct {
	out  chan []byte
	done chan struct{}
	once sync.Once
}

func newWSConn() *wsConn { return &wsConn{out: make(chan []byte, 64), done: make(chan struct{})} }

func (c *wsConn) Send(b []byte) {
	select {
	case <-c.done:
	case c.out <- b:
	default: // too slow to keep up: hang up, and the player resumes with a fresh snapshot
		c.Close()
	}
}

func (c *wsConn) Close() { c.once.Do(func() { close(c.done) }) }

func (h *Handlers) originPatterns() []string {
	var out []string
	for _, o := range h.origins {
		if u, err := url.Parse(o); err == nil && u.Host != "" {
			out = append(out, u.Host)
		}
	}
	return out
}

func (h *Handlers) live(w http.ResponseWriter, r *http.Request) {
	code := r.PathValue("code")
	// The server's own deadlines would cut a long-lived connection off.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})

	opts := &websocket.AcceptOptions{OriginPatterns: h.originPatterns()}
	if len(h.origins) == 1 && h.origins[0] == "*" {
		opts.InsecureSkipVerify = true
	}
	ws, err := websocket.Accept(w, r, opts)
	if err != nil {
		return // Accept has already answered
	}
	ws.SetReadLimit(4096)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	conn := newWSConn()
	var userID int64
	joined := false
	defer func() {
		conn.Close()
		if joined {
			h.hub.Detach(code, userID, conn)
		}
	}()

	// The writer sends what is queued, then hangs up when the connection is closed.
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		defer cancel()
		write := func(b []byte) bool {
			wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
			defer wcancel()
			return ws.Write(wctx, websocket.MessageText, b) == nil
		}
		for {
			select {
			case b := <-conn.out:
				if !write(b) {
					return
				}
			case <-conn.done:
				for { // flush what was queued before the hang-up, such as the reason
					select {
					case b := <-conn.out:
						if !write(b) {
							return
						}
					default:
						_ = ws.Close(websocket.StatusNormalClosure, "")
						return
					}
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	// Ping, so a silently dead connection is noticed and the player shown as away.
	go func() {
		t := time.NewTicker(PingEvery)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				pctx, pcancel := context.WithTimeout(ctx, 10*time.Second)
				err := ws.Ping(pctx)
				pcancel()
				if err != nil {
					conn.Close()
					return
				}
			case <-ctx.Done():
				return
			case <-conn.done:
				return
			}
		}
	}()

	// The first message must be join, with the token.
	join, ok := h.readJoin(ctx, ws)
	if !ok || join.Type != "join" {
		conn.Send(errorMsg(ErrBadMessage, "the first message must be join"))
		conn.Close()
		<-writerDone
		return
	}
	uid, err := h.auth(ctx, join.Token)
	if err != nil {
		send(conn, ErrUnauthorized)
		conn.Close()
		<-writerDone
		return
	}
	id, err := h.hub.deps.Identity(ctx, uid)
	if err != nil {
		send(conn, ErrUnauthorized)
		conn.Close()
		<-writerDone
		return
	}
	if !id.Named {
		if n := CleanName(join.Name); n != "" {
			id.Name = n
		}
	}
	id.Old, id.BuiltIn = !client.Current(r.Context()), !client.AnyCategory(r.Context())
	id.Device, id.Roster = join.Instance, join.Roster
	if !h.hub.Attach(code, id, conn, join.Compact) {
		conn.Close()
		<-writerDone
		return
	}
	userID, joined = uid, true

	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			break
		}
		var m ClientMessage
		if json.Unmarshal(data, &m) != nil {
			send(conn, ErrBadMessage)
			continue
		}
		h.hub.Handle(code, userID, conn, m)
		select {
		case <-conn.done: // the hub hung up on us (removed, closed, replaced)
			<-writerDone
			return
		default:
		}
	}
	conn.Close()
	<-writerDone
}

type joinMessage struct {
	Type  string `json:"type"`
	Token string `json:"token"`
	Name  string `json:"name"`
	// Compact asks for short "answered" messages in place of a whole snapshot each time someone answers.
	Compact bool `json:"compact"`
	// Roster asks for "players" and "countdown" messages in place of a whole snapshot each time the player list
	// or the countdown changes. Apps in use before it send compact alone and don't know those messages.
	Roster bool `json:"roster"`
	// Instance is a random id for this run of the app, so a phone isn't told that it replaced itself.
	Instance string `json:"instance"`
}

// readJoin reads the first message, which has ten seconds to arrive.
func (h *Handlers) readJoin(ctx context.Context, ws *websocket.Conn) (m joinMessage, ok bool) {
	rctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_, data, err := ws.Read(rctx)
	if err != nil {
		return m, false
	}
	return m, json.Unmarshal(data, &m) == nil
}

// --- Staff -----------------------------------------------------------------------------------

func roomGone() error {
	return httpx.NewError(http.StatusNotFound, "room_not_found", "that room has closed")
}

func (h *Handlers) adminList(w http.ResponseWriter, r *http.Request) error {
	return httpx.OK(w, map[string]any{"rooms": h.hub.List()})
}

func (h *Handlers) adminGet(w http.ResponseWriter, r *http.Request) error {
	d, ok := h.hub.Detail(r.PathValue("id"))
	if !ok {
		return roomGone()
	}
	return httpx.OK(w, d)
}

func note(r *http.Request) (string, error) {
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return "", err
	}
	n := strings.TrimSpace(body.Note)
	if n == "" || len([]rune(n)) > 500 {
		return "", httpx.BadRequest("note_invalid", "write a note of 1 to 500 characters")
	}
	return n, nil
}

func (h *Handlers) adminClose(w http.ResponseWriter, r *http.Request) error {
	n, err := note(r)
	if err != nil {
		return err
	}
	if !h.hub.Close(r.PathValue("id")) {
		return roomGone()
	}
	h.audit(r.Context(), "closed", r.PathValue("id"), nil, auth.MustPrincipal(r.Context()).UserID, n)
	return httpx.NoContent(w)
}

func (h *Handlers) adminKick(w http.ResponseWriter, r *http.Request) error {
	userID, err := strconv.ParseInt(r.PathValue("userId"), 10, 64)
	if err != nil || userID < 1 {
		return httpx.NewError(http.StatusNotFound, "room_player_not_found", "that player isn't in this room")
	}
	n, err := note(r)
	if err != nil {
		return err
	}
	d, found, err := h.hub.Kick(r.PathValue("id"), userID)
	var ref Refusal
	switch {
	case errors.As(err, &ref):
		return httpx.Conflict(ref.Code, "the host can't be removed; close the room instead")
	case err != nil:
		return err
	case !found:
		// The room is gone, or the player isn't in it: tell them apart, as the portal does.
		if _, ok := h.hub.Detail(r.PathValue("id")); !ok {
			return roomGone()
		}
		return httpx.NewError(http.StatusNotFound, "room_player_not_found", "that player isn't in this room")
	}
	h.audit(r.Context(), "kicked", r.PathValue("id"), &userID, auth.MustPrincipal(r.Context()).UserID, n)
	if d == nil { // removing them emptied the room
		return roomGone()
	}
	return httpx.OK(w, d)
}

// audit keeps staff actions, with the reason given. The game's history doesn't say who did what.
func (h *Handlers) audit(ctx context.Context, action, gameID string, user *int64, actor int64, note string) {
	if _, err := h.pool.Exec(ctx, `INSERT INTO room_events (game_id, action, actor_id, user_id, note, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		gameID, action, actor, user, note, h.hub.now()); err != nil {
		slog.Error("recording a room action", "game", gameID, "action", action, "err", err)
	}
}
