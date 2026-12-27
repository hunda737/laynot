// Package config reads the service's settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env         string // "dev" or "prod"
	Port        string
	DatabaseURL string
	JWTSecret   []byte
	BotToken    string // same bot as the Node server; used to check Telegram initData

	// Shared with the Node bot, which uses it to hand over phone numbers. Empty turns that off.
	BotAPISecret string

	// Promoted to admin when they sign in.
	AdminTelegramIDs map[int64]bool
	AdminPhones      map[string]bool

	CORSOrigins []string
	TrustProxy  bool    // take the client IP from X-Forwarded-For (only behind a proxy you control)
	RateLimit   float64 // requests per second per IP (burst is twice this)
	DailyTZ     *time.Location
	SMSProvider string // "console" for now
}

func (c *Config) IsProd() bool { return c.Env == "prod" }

func Load() (*Config, error) {
	c := &Config{
		Env:          get("ENV", "dev"),
		Port:         get("PORT", "8080"),
		DatabaseURL:  os.Getenv("DATABASE_URL"),
		JWTSecret:    []byte(os.Getenv("JWT_SECRET")),
		BotToken:     os.Getenv("BOT_TOKEN"),
		BotAPISecret: get("BOT_API_SECRET", ""),
		SMSProvider:  get("SMS_PROVIDER", "console"),
		AdminPhones:  map[string]bool{},
	}
	var errs []error
	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL is required"))
	}
	if len(c.JWTSecret) < 32 {
		errs = append(errs, errors.New("JWT_SECRET must be at least 32 characters"))
	}
	if c.BotAPISecret != "" && len(c.BotAPISecret) < 32 {
		errs = append(errs, errors.New("BOT_API_SECRET must be at least 32 characters"))
	}
	if c.IsProd() && c.BotToken == "" {
		errs = append(errs, errors.New("BOT_TOKEN is required in prod"))
	}
	if c.IsProd() && c.SMSProvider == "console" {
		errs = append(errs, errors.New("SMS_PROVIDER=console is not allowed in prod"))
	}

	ids, err := parseIDs(os.Getenv("ADMIN_TELEGRAM_IDS"))
	if err != nil {
		errs = append(errs, err)
	}
	c.AdminTelegramIDs = ids
	for _, p := range splitList(os.Getenv("ADMIN_PHONES")) {
		c.AdminPhones[p] = true // normalized by the caller of IsAdminPhone
	}
	c.CORSOrigins = splitList(get("CORS_ORIGINS", "http://localhost:8081"))
	c.TrustProxy = get("TRUST_PROXY", "false") == "true"
	if c.RateLimit, err = strconv.ParseFloat(get("RATE_LIMIT_RPS", "20"), 64); err != nil || c.RateLimit <= 0 {
		errs = append(errs, errors.New("RATE_LIMIT_RPS must be a positive number"))
	}

	loc, err := time.LoadLocation(get("DAILY_TZ", "Africa/Addis_Ababa"))
	if err != nil {
		// Windows machines without Go's zoneinfo: EAT has no DST, so a fixed zone is exact.
		loc = time.FixedZone("EAT", 3*60*60)
	}
	c.DailyTZ = loc

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return c, nil
}

func get(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func parseIDs(s string) (map[int64]bool, error) {
	out := map[int64]bool{}
	for _, p := range splitList(s) {
		id, err := strconv.ParseInt(p, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("ADMIN_TELEGRAM_IDS: %q is not a number", p)
		}
		out[id] = true
	}
	return out, nil
}
