// Package picture holds the pictures questions are about: the built-in flags and logos, shipped in the program, and
// the ones staff upload. A picture is known only by a key made from its bytes, so no address or file name says what
// it shows.
package picture

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg" // the two formats we accept
	_ "image/png"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/db"
	"laynot/backend/internal/httpx"
)

// Limits for an upload. Every phone in a game downloads it, so it is kept small.
const (
	MaxBytes = 2 << 20
	minSide  = 100
	maxSide  = 4000
)

// Flag is a built-in picture, drawn from flag-icons (see flags/LICENSE and app/scripts/build-flags.mjs).
type Flag struct {
	Code string `json:"code"` // ISO 3166-1 alpha-2, lower case
	Key  string `json:"key"`
	Name struct {
		En string `json:"en"`
		Am string `json:"am"`
	} `json:"name"`
}

//go:embed flags logos
var files embed.FS

//go:embed flags.json
var list []byte

var (
	flags  []Flag
	byCode = map[string]string{}
	byKey  = map[string]bool{}
	logos  = map[string]bool{}
	keyRE  = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

func init() {
	if err := json.Unmarshal(list, &flags); err != nil {
		panic("flags.json: " + err.Error())
	}
	for _, f := range flags {
		byCode[f.Code], byKey[f.Key] = f.Key, true
	}
	entries, err := files.ReadDir("logos")
	if err != nil {
		panic("logos: " + err.Error())
	}
	for _, e := range entries {
		if key, ok := strings.CutSuffix(e.Name(), ".png"); ok {
			logos[key] = true
		}
	}
}

// Flags lists the built-in flags.
func Flags() []Flag { return flags }

// ValidKey reports whether s has the shape of a picture's key.
func ValidKey(s string) bool { return keyRE.MatchString(s) }

// Resolve turns what a person wrote into a key: "" and a key stay as they are, and a country code such as "et"
// or "flag:et" becomes that flag's key. Anything else comes back unchanged, to be refused as unknown.
func Resolve(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if key, ok := byCode[strings.TrimPrefix(s, "flag:")]; ok {
		return key
	}
	return s
}

// KeyOf is the key of a picture with these bytes.
func KeyOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])[:32]
}

// Exists reports whether there is a picture with this key.
func Exists(ctx context.Context, q db.Querier, key string) (bool, error) {
	if byKey[key] || logos[key] {
		return true, nil
	}
	var ok bool
	err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM question_pictures WHERE key = $1)`, key).Scan(&ok)
	return ok, err
}

var errNotFound = httpx.NotFound("picture not found")

// Get returns a picture's type and bytes.
func Get(ctx context.Context, q db.Querier, key string) (contentType string, data []byte, err error) {
	if !ValidKey(key) {
		return "", nil, errNotFound
	}
	if byKey[key] {
		data, err = files.ReadFile("flags/" + key + ".png")
		return "image/png", data, err
	}
	if logos[key] {
		data, err = files.ReadFile("logos/" + key + ".png")
		return "image/png", data, err
	}
	err = q.QueryRow(ctx, `SELECT content_type, data FROM question_pictures WHERE key = $1`, key).Scan(&contentType, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, errNotFound
	}
	return contentType, data, err
}

// Save keeps an uploaded picture and returns its key. The type comes from the bytes, not from what the browser
// says. The same picture uploaded twice is kept once.
func Save(ctx context.Context, pool *pgxpool.Pool, userID int64, data []byte) (string, error) {
	contentType := http.DetectContentType(data)
	if contentType != "image/jpeg" && contentType != "image/png" {
		return "", httpx.BadRequest("image_invalid", "the picture must be a JPG or PNG file")
	}
	if len(data) > MaxBytes {
		return "", httpx.NewError(http.StatusRequestEntityTooLarge, "body_too_large", "the picture is larger than 2 MB")
	}
	size, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err == nil && size.Width <= maxSide && size.Height <= maxSide {
		_, _, err = image.Decode(bytes.NewReader(data)) // the whole file, so a cut-off one is refused
	}
	if err != nil {
		return "", httpx.BadRequest("image_invalid", "that picture file is damaged")
	}
	if size.Width < minSide || size.Height < minSide || size.Width > maxSide || size.Height > maxSide ||
		size.Width > 4*size.Height || size.Height > 4*size.Width {
		return "", httpx.BadRequest("image_invalid", "use a picture between 100 and 4000 pixels on each side, no more than 4 times as long as it is wide")
	}
	key := KeyOf(data)
	_, err = pool.Exec(ctx, `INSERT INTO question_pictures (key, content_type, data, created_by) VALUES ($1, $2, $3, $4)
		ON CONFLICT (key) DO NOTHING`, key, contentType, data, userID)
	return key, err
}
