package config

import (
	"strings"
	"testing"
)

func setEnv(t *testing.T, over map[string]string) {
	t.Helper()
	env := map[string]string{
		"ENV": "", "PORT": "", "DATABASE_URL": "postgres://x", "JWT_SECRET": strings.Repeat("s", 32), "BOT_TOKEN": "1:x",
		"BOT_API_SECRET": "", "ADMIN_TELEGRAM_IDS": "", "ADMIN_PHONES": "", "CORS_ORIGINS": "", "TRUST_PROXY": "",
		"RATE_LIMIT_RPS": "", "DAILY_TZ": "", "LOGIN_CODES": "", "STAFF_ALERTS": "", "SMS_PROVIDER": "", "TELEGRAM_API": "", "TG_BOT": "", "TG_APP": "",
	}
	for k, v := range over {
		env[k] = v
	}
	for k, v := range env {
		t.Setenv(k, v)
	}
}

func TestLoginCodes(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want string // empty: refused
	}{
		{"dev default", nil, LoginCodesConsole},
		{"dev can try the bot", map[string]string{"LOGIN_CODES": "telegram"}, LoginCodesTelegram},
		{"dev bot codes need a token", map[string]string{"LOGIN_CODES": "telegram", "BOT_TOKEN": ""}, ""},
		{"prod needs no provider", map[string]string{"ENV": "prod"}, LoginCodesTelegram},
		{"prod ignores the old setting", map[string]string{"ENV": "prod", "SMS_PROVIDER": "console"}, LoginCodesTelegram},
		{"prod never logs codes", map[string]string{"ENV": "prod", "LOGIN_CODES": "console"}, ""},
		{"prod needs the bot", map[string]string{"ENV": "prod", "BOT_TOKEN": ""}, ""},
		{"unknown env", map[string]string{"ENV": "production"}, ""},
		{"unknown value", map[string]string{"LOGIN_CODES": "sms"}, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			setEnv(t, c.env)
			cfg, err := Load()
			if c.want == "" {
				if err == nil {
					t.Fatalf("accepted with LoginCodes %q", cfg.LoginCodes)
				}
				return
			}
			if err != nil || cfg.LoginCodes != c.want {
				t.Fatalf("got %+v, %v", cfg, err)
			}
		})
	}
}

func TestStaffAlerts(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want string // empty: refused
	}{
		{"dev never messages people by default", nil, StaffAlertsConsole},
		{"dev can try the bot", map[string]string{"STAFF_ALERTS": "telegram"}, StaffAlertsTelegram},
		{"dev bot needs a token", map[string]string{"STAFF_ALERTS": "telegram", "BOT_TOKEN": ""}, ""},
		{"prod sends", map[string]string{"ENV": "prod"}, StaffAlertsTelegram},
		{"prod can turn it down", map[string]string{"ENV": "prod", "STAFF_ALERTS": "console"}, StaffAlertsConsole},
		{"unknown value", map[string]string{"STAFF_ALERTS": "sms"}, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			setEnv(t, c.env)
			cfg, err := Load()
			if c.want == "" {
				if err == nil {
					t.Fatalf("accepted with StaffAlerts %q", cfg.StaffAlerts)
				}
				return
			}
			if err != nil || cfg.StaffAlerts != c.want {
				t.Fatalf("got %+v, %v", cfg, err)
			}
		})
	}
}

func TestEventLink(t *testing.T) {
	cases := []struct {
		bot, app, want string
		ok             bool
	}{
		{"", "", "", true},
		{"some_bot", "play", "https://t.me/some_bot/play?startapp=e_live", true},
		{"@some_bot", "play", "https://t.me/some_bot/play?startapp=e_live", true},
		{"some_bot", "", "", false},
		{"", "play", "", false},
		{"some_bot", "play?x=1", "", false},
	}
	for _, c := range cases {
		setEnv(t, map[string]string{"TG_BOT": c.bot, "TG_APP": c.app})
		cfg, err := Load()
		if (err == nil) != c.ok {
			t.Fatalf("%q %q: %v", c.bot, c.app, err)
		}
		if c.ok && cfg.EventLink() != c.want {
			t.Fatalf("%q %q: %s", c.bot, c.app, cfg.EventLink())
		}
	}
}
