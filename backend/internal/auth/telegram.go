// Package auth holds the sign-in primitives: Telegram initData, phone OTP codes, JWTs and the
// middleware that turns a bearer token into the calling user.
package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// TelegramUser is the "user" object inside the Mini App's initData.
type TelegramUser struct {
	ID           int64  `json:"id"`
	FirstName    string `json:"first_name"`
	LastName     string `json:"last_name,omitempty"`
	Username     string `json:"username,omitempty"`
	LanguageCode string `json:"language_code,omitempty"`
}

const initDataMaxAge = 24 * time.Hour

var hashRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// VerifyInitData checks the signed launch data the Mini App sends, so a request can only come
// from a real Telegram user of this bot. A port of verifyInitData in server/src/auth.js.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
func VerifyInitData(initData, botToken string, now time.Time) (*TelegramUser, bool) {
	if botToken == "" || initData == "" || len(initData) > 4096 {
		return nil, false
	}
	params, err := url.ParseQuery(initData)
	if err != nil {
		return nil, false
	}
	hash := params.Get("hash")
	if !hashRe.MatchString(hash) {
		return nil, false
	}
	params.Del("hash")

	expected := sign(params, botToken)
	given, _ := hex.DecodeString(hash)
	if !hmac.Equal(given, expected) {
		return nil, false
	}

	authDate, err := strconv.ParseInt(params.Get("auth_date"), 10, 64)
	if err != nil {
		return nil, false
	}
	age := now.Sub(time.Unix(authDate, 0))
	if age > initDataMaxAge || age < -5*time.Minute {
		return nil, false
	}

	var u TelegramUser
	if err := json.Unmarshal([]byte(params.Get("user")), &u); err != nil || u.ID == 0 {
		return nil, false
	}
	return &u, true
}

func sign(params url.Values, botToken string) []byte {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var lines []string
	for _, k := range keys {
		for _, v := range params[k] {
			lines = append(lines, k+"="+v)
		}
	}
	secret := hmacSHA256([]byte("WebAppData"), []byte(botToken))
	return hmacSHA256(secret, []byte(strings.Join(lines, "\n")))
}

// SignInitData builds initData the way Telegram does. Used by tests and local tools.
func SignInitData(fields map[string]string, botToken string) string {
	params := url.Values{}
	for k, v := range fields {
		params.Set(k, v)
	}
	params.Set("hash", hex.EncodeToString(sign(params, botToken)))
	return params.Encode()
}

func hmacSHA256(key, data []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return m.Sum(nil)
}
