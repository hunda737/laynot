// Package broadcast keeps the messages admins send to players through the bot. This server only stores them:
// the bot asks for the next one, sends it and reports how far it is.
package broadcast

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg" // the two formats we accept
	_ "image/png"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/httpx"
)

const (
	MaxImageBytes = 5 << 20
	maxTitle      = 120
	maxText       = 4000 // Telegram allows 4096 in a message
	maxCaption    = 1000 // and 1024 under a picture
	maxButtons    = 4
	maxButtonText = 40
	maxURL        = 500
	listSize      = 50
	// The bot asks for work every few seconds. Silent for longer than this means it is not running.
	botSilentAfter = time.Minute
)

type Button struct {
	Text string `json:"text"`
	Kind string `json:"kind"` // play: opens the game. link: opens URL.
	URL  string `json:"url,omitempty"`
}

type Broadcast struct {
	ID         int64      `json:"id"`
	Title      string     `json:"title"`
	Body       string     `json:"body"`
	HasImage   bool       `json:"hasImage"`
	Buttons    []Button   `json:"buttons"`
	Audience   string     `json:"audience"`
	Status     string     `json:"status"`
	Total      int        `json:"total"`
	Sent       int        `json:"sent"`
	Blocked    int        `json:"blocked"`
	Failed     int        `json:"failed"`
	CreatedBy  string     `json:"createdBy"`
	CreatedAt  time.Time  `json:"createdAt"`
	FinishedAt *time.Time `json:"finishedAt"`
}

type Input struct {
	Title    string   `json:"title"`
	Body     string   `json:"body"`
	ImageID  *int64   `json:"imageId"`
	Buttons  []Button `json:"buttons"`
	Audience string   `json:"audience"`
	Test     bool     `json:"test"` // only to the admin who asks
}

// Counts is how many players the bot can write to, by the language they chose.
type Counts struct {
	All int `json:"all"`
	En  int `json:"en"`
	Am  int `json:"am"`
}

type Bot struct {
	Online   bool   `json:"online"`
	Audience Counts `json:"audience"`
}

// Job is what the bot needs to send one broadcast.
type Job struct {
	ID             int64    `json:"id"`
	Title          string   `json:"title"`
	Body           string   `json:"body"`
	HasImage       bool     `json:"hasImage"`
	Buttons        []Button `json:"buttons"`
	Audience       string   `json:"audience"`
	TestTelegramID *int64   `json:"testTelegramId"`
}

type Progress struct {
	Total   int  `json:"total"`
	Sent    int  `json:"sent"`
	Blocked int  `json:"blocked"`
	Failed  int  `json:"failed"`
	Done    bool `json:"done"`
}

type Service struct {
	pool *pgxpool.Pool
	now  func() time.Time

	mu       sync.Mutex
	seenAt   time.Time
	audience Counts
}

func NewService(pool *pgxpool.Pool) *Service { return &Service{pool: pool, now: time.Now} }

// SetClock replaces the clock (tests only).
func (s *Service) SetClock(now func() time.Time) { s.now = now }

func (s *Service) Bot() Bot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return Bot{Online: !s.seenAt.IsZero() && s.now().Sub(s.seenAt) < botSilentAfter, Audience: s.audience}
}

func invalid(msg string) error { return httpx.BadRequest("broadcast_invalid", msg) }

// textLen counts the way Telegram does.
func textLen(s string) int { return len(utf16.Encode([]rune(s))) }

func (in *Input) clean() error {
	in.Title, in.Body = strings.TrimSpace(in.Title), strings.TrimSpace(in.Body)
	if in.Title == "" && in.Body == "" {
		return invalid("write a title or a description")
	}
	if textLen(in.Title) > maxTitle {
		return invalid("the title can be at most 120 characters")
	}
	length := textLen(in.Title) + textLen(in.Body)
	if in.ImageID != nil && length > maxCaption {
		return invalid("with an image, the title and description together can be at most 1000 characters")
	}
	if length > maxText {
		return invalid("the title and description together can be at most 4000 characters")
	}
	if in.Audience != "all" && in.Audience != "en" && in.Audience != "am" {
		return invalid("choose who gets it")
	}
	if len(in.Buttons) > maxButtons {
		return invalid("at most 4 buttons")
	}
	if in.Buttons == nil {
		in.Buttons = []Button{}
	}
	for i := range in.Buttons {
		b := &in.Buttons[i]
		b.Text, b.URL = strings.TrimSpace(b.Text), strings.TrimSpace(b.URL)
		if b.Text == "" || textLen(b.Text) > maxButtonText {
			return invalid("every button needs a text of at most 40 characters")
		}
		switch b.Kind {
		case "play":
			b.URL = ""
		case "link":
			u, err := url.Parse(b.URL)
			if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || len(b.URL) > maxURL {
				return invalid("the link of the button “" + b.Text + "” must start with https://")
			}
		default:
			return invalid("a button opens the game or a link")
		}
	}
	return nil
}

// SaveImage keeps a picture for a broadcast. The type comes from the bytes, not from what the browser says.
func (s *Service) SaveImage(ctx context.Context, userID int64, data []byte) (id int64, err error) {
	contentType := http.DetectContentType(data)
	if contentType != "image/jpeg" && contentType != "image/png" {
		return 0, httpx.BadRequest("image_invalid", "the image must be a JPG or PNG file")
	}
	size, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, httpx.BadRequest("image_invalid", "that image file is damaged")
	}
	// Telegram's own limits for photos.
	if size.Width+size.Height > 10000 || size.Width > 20*size.Height || size.Height > 20*size.Width {
		return 0, httpx.BadRequest("image_invalid", "that image is too large or too narrow for Telegram")
	}
	err = s.pool.QueryRow(ctx, `INSERT INTO broadcast_images (content_type, data, created_by, created_at)
		VALUES ($1, $2, $3, $4) RETURNING id`, contentType, data, userID, s.now()).Scan(&id)
	return id, err
}

func (s *Service) Create(ctx context.Context, userID int64, in Input) (*Broadcast, error) {
	if err := in.clean(); err != nil {
		return nil, err
	}
	if !s.Bot().Online {
		// Not queued: a message that goes out hours later by surprise is worse than an error now.
		return nil, httpx.NewError(http.StatusServiceUnavailable, "bot_offline", "the bot is not running, so nothing was sent")
	}
	if in.ImageID != nil {
		var ok bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM broadcast_images WHERE id = $1)`, *in.ImageID).Scan(&ok); err != nil {
			return nil, err
		}
		if !ok {
			return nil, httpx.BadRequest("image_invalid", "choose the image again")
		}
	}
	var testID *int64
	if in.Test {
		err := s.pool.QueryRow(ctx, `SELECT subject::bigint FROM identities WHERE provider = 'telegram' AND user_id = $1`, userID).Scan(&testID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, httpx.Conflict("no_telegram", "your account has no Telegram, so there is nowhere to send a test")
		}
		if err != nil {
			return nil, err
		}
	}
	buttons, err := json.Marshal(in.Buttons)
	if err != nil {
		return nil, err
	}
	var id int64
	if err := s.pool.QueryRow(ctx, `INSERT INTO broadcasts (title, body, image_id, buttons, audience, test_telegram_id, created_by, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
		in.Title, in.Body, in.ImageID, buttons, in.Audience, testID, userID, s.now()).Scan(&id); err != nil {
		return nil, err
	}
	return s.get(ctx, id)
}

const selectBroadcast = `SELECT b.id, b.title, b.body, b.image_id IS NOT NULL, b.buttons, b.audience, b.status,
	b.total, b.sent, b.blocked, b.failed, u.display_name, b.created_at, b.finished_at
	FROM broadcasts b JOIN users u ON u.id = b.created_by `

func scan(row pgx.CollectableRow) (*Broadcast, error) {
	var b Broadcast
	err := row.Scan(&b.ID, &b.Title, &b.Body, &b.HasImage, &b.Buttons, &b.Audience, &b.Status,
		&b.Total, &b.Sent, &b.Blocked, &b.Failed, &b.CreatedBy, &b.CreatedAt, &b.FinishedAt)
	return &b, err
}

func (s *Service) get(ctx context.Context, id int64) (*Broadcast, error) {
	rows, err := s.pool.Query(ctx, selectBroadcast+`WHERE b.id = $1`, id)
	if err != nil {
		return nil, err
	}
	b, err := pgx.CollectExactlyOneRow(rows, scan)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, httpx.NotFound("broadcast not found")
	}
	return b, err
}

// List is the newest broadcasts, without the tests.
func (s *Service) List(ctx context.Context) ([]*Broadcast, error) {
	rows, err := s.pool.Query(ctx, selectBroadcast+`WHERE b.test_telegram_id IS NULL ORDER BY b.id DESC LIMIT $1`, listSize)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, scan)
	if out == nil {
		out = []*Broadcast{}
	}
	return out, err
}

// Cancel stops a broadcast. Players who already got it keep it.
func (s *Service) Cancel(ctx context.Context, id int64) (*Broadcast, error) {
	tag, err := s.pool.Exec(ctx, `UPDATE broadcasts SET status = 'cancelled', finished_at = $2
		WHERE id = $1 AND status IN ('queued', 'sending')`, id, s.now())
	if err != nil {
		return nil, err
	}
	b, err := s.get(ctx, id)
	if err == nil && tag.RowsAffected() == 0 {
		return nil, httpx.Conflict("already_finished", "it has already finished")
	}
	return b, err
}

// --- For the bot -----------------------------------------------------------------------------

// Next gives the bot the oldest unfinished broadcast, tests first, or nil. One it was already sending comes
// back after a restart: the bot remembers who got it. counts is who it can write to right now.
func (s *Service) Next(ctx context.Context, counts Counts) (*Job, error) {
	s.mu.Lock()
	s.seenAt, s.audience = s.now(), counts
	s.mu.Unlock()
	var j Job
	err := s.pool.QueryRow(ctx, `UPDATE broadcasts SET status = 'sending' WHERE id = (
			SELECT id FROM broadcasts WHERE status IN ('queued', 'sending') ORDER BY test_telegram_id IS NULL, id LIMIT 1 FOR UPDATE
		) RETURNING id, title, body, image_id IS NOT NULL, buttons, audience, test_telegram_id`).
		Scan(&j.ID, &j.Title, &j.Body, &j.HasImage, &j.Buttons, &j.Audience, &j.TestTelegramID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &j, err
}

func (s *Service) Image(ctx context.Context, id int64) (contentType string, data []byte, err error) {
	err = s.pool.QueryRow(ctx, `SELECT i.content_type, i.data FROM broadcasts b JOIN broadcast_images i ON i.id = b.image_id
		WHERE b.id = $1`, id).Scan(&contentType, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		err = httpx.NotFound("image not found")
	}
	return contentType, data, err
}

// Report saves how far the bot is and says whether an admin has cancelled it meanwhile.
func (s *Service) Report(ctx context.Context, id int64, p Progress) (cancelled bool, err error) {
	s.mu.Lock()
	s.seenAt = s.now() // busy sending, not gone
	s.mu.Unlock()
	var status string
	err = s.pool.QueryRow(ctx, `UPDATE broadcasts SET total = $2, sent = $3, blocked = $4, failed = $5,
			finished_at = CASE WHEN $6 AND status = 'sending' THEN $7 ELSE finished_at END,
			status = CASE WHEN $6 AND status = 'sending' THEN 'done' ELSE status END
		WHERE id = $1 RETURNING status`, id, p.Total, p.Sent, p.Blocked, p.Failed, p.Done, s.now()).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, httpx.NotFound("broadcast not found")
	}
	return status == "cancelled", err
}
