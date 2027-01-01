// Package config reads the service's settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env         string // "dev" or "prod"
	Port        string
	BindHost    string // address to listen on; empty is every network interface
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

	// Reward ads are refused. The server can't yet confirm an ad was watched, so production leaves them off.
	AdRewardsOff bool

	// How one-time sign-in codes travel: LoginCodesConsole or LoginCodesTelegram. There is no SMS.
	LoginCodes string
	// How reminders to editors and admins travel: StaffAlertsConsole or StaffAlertsTelegram.
	StaffAlerts string

	// Public names from BotFather: the bot's username and the Mini App's short name. Both or neither. They make
	// the event link shown in the portal.
	TGBot, TGApp string

	TelegramAPI string // base address of the Telegram Bot API; only tests change it
}

const (
	// LoginCodesConsole writes codes to the log, for any phone. Development only.
	LoginCodesConsole = "console"
	// LoginCodesTelegram has our bot send codes, and only to staff. Players sign in with Telegram itself.
	LoginCodesTelegram = "telegram"
)

const (
	// StaffAlertsConsole writes reminders to the log, so a local run never messages real people.
	StaffAlertsConsole = "console"
	// StaffAlertsTelegram has our bot send them.
	StaffAlertsTelegram = "telegram"
)

var tgName = regexp.MustCompile(`^\w+$`)

// EventLink opens the Mini App on whichever room is the event room. It never changes, so it can be printed.
// "e_live" is what app/src/lib/startParam.ts reads. "" when the bot isn't named.
func (c *Config) EventLink() string {
	if c.TGBot == "" || c.TGApp == "" {
		return ""
	}
	return "https://t.me/" + c.TGBot + "/" + c.TGApp + "?startapp=e_live"
}

func (c *Config) IsProd() bool { return c.Env == "prod" }

func Load() (*Config, error) {
	c := &Config{
		Env:          get("ENV", "dev"),
		Port:         get("PORT", "8080"),
		BindHost:     get("BIND_HOST", ""),
		DatabaseURL:  os.Getenv("DATABASE_URL"),
		JWTSecret:    []byte(os.Getenv("JWT_SECRET")),
		BotToken:     os.Getenv("BOT_TOKEN"),
		BotAPISecret: get("BOT_API_SECRET", ""),
		TelegramAPI:  strings.TrimRight(get("TELEGRAM_API", "https://api.telegram.org"), "/"),
		AdminPhones:  map[string]bool{},
	}
	c.TGBot, c.TGApp = strings.TrimPrefix(get("TG_BOT", ""), "@"), get("TG_APP", "")
	var errs []error
	if (c.TGBot == "") != (c.TGApp == "") {
		errs = append(errs, errors.New("set both TG_BOT and TG_APP, or neither"))
	} else if c.TGBot != "" && (!tgName.MatchString(c.TGBot) || !tgName.MatchString(c.TGApp)) {
		errs = append(errs, errors.New("TG_BOT and TG_APP may only contain letters, digits and underscores"))
	}
	// A typo such as "production" must not quietly run with development settings.
	if c.Env != "dev" && c.Env != "prod" {
		errs = append(errs, errors.New("ENV must be dev or prod"))
	}
	defaultCodes, defaultAlerts := LoginCodesConsole, StaffAlertsConsole
	if c.IsProd() {
		defaultCodes, defaultAlerts = LoginCodesTelegram, StaffAlertsTelegram
	}
	defaultAds := "on"
	if c.IsProd() {
		defaultAds = "off"
	}
	switch v := get("AD_REWARDS", defaultAds); v {
	case "on", "off":
		c.AdRewardsOff = v == "off"
	default:
		errs = append(errs, errors.New("AD_REWARDS must be on or off"))
	}
	c.LoginCodes = get("LOGIN_CODES", defaultCodes)
	c.StaffAlerts = get("STAFF_ALERTS", defaultAlerts)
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
	switch c.LoginCodes {
	case LoginCodesConsole:
		if c.IsProd() {
			errs = append(errs, errors.New("LOGIN_CODES=console is not allowed in prod: it writes sign-in codes to the log"))
		}
	case LoginCodesTelegram:
		if c.BotToken == "" && !c.IsProd() {
			errs = append(errs, errors.New("LOGIN_CODES=telegram needs BOT_TOKEN"))
		}
	default:
		errs = append(errs, errors.New("LOGIN_CODES must be console or telegram"))
	}
	switch {
	case c.StaffAlerts != StaffAlertsConsole && c.StaffAlerts != StaffAlertsTelegram:
		errs = append(errs, errors.New("STAFF_ALERTS must be console or telegram"))
	case c.StaffAlerts == StaffAlertsTelegram && c.BotToken == "" && !c.IsProd():
		errs = append(errs, errors.New("STAFF_ALERTS=telegram needs BOT_TOKEN"))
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
