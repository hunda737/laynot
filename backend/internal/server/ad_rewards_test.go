package server

import (
	"net/http/httptest"
	"testing"
)

// With AD_REWARDS=off, as in production, a claimed ad is worth nothing.
func TestAdRewardsOff(t *testing.T) {
	e := newEnv(t)
	e.cfg.AdRewardsOff = true
	deps := NewDeps(e.pool, e.cfg, e.codes)
	deps.SetClock(e.now)
	srv := httptest.NewServer(New(e.pool, e.cfg, deps))
	t.Cleanup(srv.Close)
	e.srv = srv

	s := e.telegramLogin(2101, "p")
	var refused struct {
		Error struct{ Code string }
	}
	e.must(403, "POST", "/v1/wallet/ad-reward", s.AccessToken, map[string]string{"requestId": "ad-1"}, &refused)
	if refused.Error.Code != "ad_rewards_off" {
		t.Fatalf("code: %q", refused.Error.Code)
	}
	var w walletT
	e.must(200, "GET", "/v1/wallet", s.AccessToken, nil, &w)
	if w.AdsLeft != 5 {
		t.Fatalf("a refused ad was counted: %+v", w)
	}
}
