package room

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5"

	"laynot/backend/internal/client"
	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// An event is a run of games behind one permanent link. Staff mark which open room is current; players who
// follow the link, or who were refused a room, wait until it can be joined.

const settingEvent = "live_event_on"

// event is guarded by the hub's lock. Whether an event is on is also saved, because a restart closes every
// room but must leave the players waiting. Which room is current isn't: that room is gone.
type event struct {
	known  bool // on has been read from the settings, or set since
	on     bool
	gameID string // the current room, by game id since codes are reused
	hostID int64  // whose next room takes over when this one is done; 0 for nobody
}

// EventView is the event as one player sees it.
type EventView struct {
	On   bool  `json:"on"`
	Room *Info `json:"room"` // the current room, until it closes
	// CanJoin is true when this player can go in now, or is already in.
	CanJoin bool `json:"canJoin"`
}

// Event is the current event for one player.
func (h *Hub) Event(userID int64) EventView {
	h.mu.Lock()
	v := EventView{On: h.event.on}
	code := ""
	if r := h.byGame[h.event.gameID]; r != nil && v.On {
		code = r.code
	}
	h.mu.Unlock()
	if code == "" {
		return v
	}
	info, refusal := h.Lookup(code, userID)
	if info.Code == "" { // it closed in between
		return v
	}
	v.Room = &info
	v.CanJoin = refusal == "" && info.Phase != PhaseFinal
	return v
}

func (h *Hub) eventKnown() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.event.known
}

// loadedEvent takes what the settings say, unless staff changed it in the meantime.
func (h *Hub) loadedEvent(on bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.event.known {
		h.event = event{known: true, on: on}
	}
}

// MarkEvent makes an open room the current one. It is false when the room has closed or its game is over.
func (h *Hub) MarkEvent(gameID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.byGame[gameID]
	if r == nil {
		return false
	}
	h.advance(r, h.now())
	if r.phase == PhaseFinal {
		return false
	}
	h.event = event{known: true, on: true, gameID: gameID, hostID: r.hostID}
	return true
}

// EndEvent leaves the rooms alone: only the link stops leading to one.
func (h *Hub) EndEvent() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.event = event{known: true}
}

// eventState is the event as staff see it. gameID is "" when no room that is still open is marked.
func (h *Hub) eventState() (on bool, gameID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.byGame[h.event.gameID] != nil {
		gameID = h.event.gameID
	}
	return h.event.on, gameID
}

// carryEvent makes a new room the current one when its host's last event room is done, so "Play again" needs
// no trip to the portal. Called with the lock held.
func (h *Hub) carryEvent(r *room) {
	if !h.event.on || h.event.hostID != r.hostID {
		return
	}
	if old := h.byGame[h.event.gameID]; old != nil {
		h.advance(old, h.now())
		if old.phase != PhaseFinal {
			return
		}
	}
	h.event.gameID = r.id
}

// eventRoomClosed stops the event following a host whose room staff closed. Called with the lock held.
func (h *Hub) eventRoomClosed(r *room, reason string) {
	if r.id == h.event.gameID && reason == CloseAdmin {
		h.event.hostID = 0
	}
}

// --- REST ------------------------------------------------------------------------------------

func (h *Handlers) loadEvent(ctx context.Context) error {
	if h.hub.eventKnown() {
		return nil
	}
	var on bool
	if err := readSetting(ctx, h.pool, settingEvent, &on); err != nil {
		return err
	}
	h.hub.loadedEvent(on)
	return nil
}

// eventRoom is asked every few seconds by everyone who is waiting, so it stays off the database.
func (h *Handlers) eventRoom(w http.ResponseWriter, r *http.Request) error {
	if err := h.loadEvent(r.Context()); err != nil {
		return err
	}
	v := h.hub.Event(me(r))
	if v.Room != nil && !client.Current(r.Context()) && h.hub.HasPictures(v.Room.Code) {
		v.CanJoin = false
	}
	return httpx.OK(w, v)
}

func (h *Handlers) adminEvent(w http.ResponseWriter, r *http.Request) error {
	if err := h.loadEvent(r.Context()); err != nil {
		return err
	}
	on, gameID := h.hub.eventState()
	out := struct {
		Link   string  `json:"link"` // "" until TG_BOT and TG_APP are set
		On     bool    `json:"on"`
		GameID *string `json:"gameId"`
	}{Link: h.link, On: on}
	if gameID != "" {
		out.GameID = &gameID
	}
	return httpx.OK(w, out)
}

// putEvent marks the room of a game as current, or ends the event when gameId is null.
func (h *Handlers) putEvent(w http.ResponseWriter, r *http.Request) error {
	var body struct {
		GameID *string `json:"gameId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		return err
	}
	action, on := "event_ended", body.GameID != nil
	_, gameID := h.hub.eventState()
	if on {
		action, gameID = "event_marked", *body.GameID
		if !h.hub.MarkEvent(gameID) {
			if _, open := h.hub.Detail(gameID); open {
				return httpx.Conflict("room_finished", "that game is over; mark a room that is still open")
			}
			return roomGone()
		}
	} else {
		h.hub.EndEvent()
	}
	if err := h.saveEvent(r.Context(), me(r), on, action, gameID); err != nil {
		return err
	}
	return h.adminEvent(w, r)
}

func (h *Handlers) saveEvent(ctx context.Context, actor int64, on bool, action, gameID string) error {
	value, _ := json.Marshal(on)
	return db.WithTx(ctx, h.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, $4)
			ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
			settingEvent, value, actor, h.hub.now()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO room_events (game_id, action, actor_id, note, created_at) VALUES ($1, $2, $3, '', $4)`,
			gameID, action, actor, h.hub.now())
		return err
	})
}
