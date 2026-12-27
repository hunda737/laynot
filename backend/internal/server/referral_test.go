package server

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"
)

// --- helpers ---------------------------------------------------------------------------------

type refSummary struct {
	Code        string `json:"code"`
	Invited     int    `json:"invited"`
	Qualified   int    `json:"qualified"`
	CoinsEarned int    `json:"coinsEarned"`
	LeftToday   int    `json:"leftToday"`
	LeftTotal   int    `json:"leftTotal"`
	Invitees    []struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		Status     string `json:"status"`
		RewardedAt *int64 `json:"rewardedAt"`
	} `json:"invitees"`
	ReferredBy *string `json:"referredBy"`
}

type refRow struct {
	ID         int64   `json:"id"`
	ReferrerID int64   `json:"referrerId"`
	RefereeID  int64   `json:"refereeId"`
	Status     string  `json:"status"`
	Flagged    bool    `json:"flagged"`
	FlagReason *string `json:"flagReason"`
	CoinsPaid  int     `json:"coinsPaid"`
}

type refList struct {
	Referrals []refRow `json:"referrals"`
	Stats     struct {
		Invited, Qualified, Rewarded, Flagged, CoinsPaid int
	} `json:"stats"`
	Total int `json:"total"`
}

type refUser struct {
	session
	e *env
}

func (e *env) refUser(tg int64, name string) *refUser {
	return &refUser{session: e.telegramLogin(tg, name), e: e}
}

func (u *refUser) tok() string { return u.AccessToken }

func (u *refUser) code() string {
	var s refSummary
	u.e.must(200, "GET", "/v1/referrals/me", u.tok(), nil, &s)
	return s.Code
}

func (u *refUser) me() refSummary {
	var s refSummary
	u.e.must(200, "GET", "/v1/referrals/me", u.tok(), nil, &s)
	return s
}

func (u *refUser) claim(want int, code string) string {
	u.e.t.Helper()
	var out struct {
		Error struct{ Code string } `json:"error"`
	}
	u.e.must(want, "POST", "/v1/referrals/claim", u.tok(), map[string]string{"code": code}, &out)
	return out.Error.Code
}

func (u *refUser) hint() int {
	var out struct {
		Coins int `json:"coins"`
	}
	u.e.must(200, "POST", "/v1/referrals/qualified", u.tok(), nil, &out)
	return out.Coins
}

func (u *refUser) coins() int {
	var w struct {
		Coins int `json:"coins"`
	}
	u.e.must(200, "GET", "/v1/wallet", u.tok(), nil, &w)
	return w.Coins
}

// verifyPhone gives the player a verified phone, the way signing up would.
func (u *refUser) verifyPhone() {
	u.e.exec(`UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1`, u.User.ID, fmt.Sprintf("+2519%08d", u.User.ID))
}

// finishDaily records a finished Daily Challenge. The qualifying rule reads this record, so writing the
// row is the same as playing it, without the question bank.
func (u *refUser) finishDaily(flagged bool) {
	u.e.exec(`INSERT INTO daily_attempts (user_id, day, finished_at, score, correct, flagged) VALUES ($1, '2026-11-26', now(), 500, 5, $2)
		ON CONFLICT (user_id, day) DO NOTHING`, u.User.ID, flagged)
}

// qualify makes the player a valid friend: verified phone and a finished Daily.
func (u *refUser) qualify() { u.verifyPhone(); u.finishDaily(false) }

func (e *env) admin(tg int64) *refUser {
	s := e.telegramLogin(tg, "admin")
	e.promote(s.User.ID, "admin")
	return &refUser{session: s, e: e}
}

func (e *env) setReferralSettings(tok string, over map[string]any) {
	e.t.Helper()
	body := map[string]any{"enabled": true, "referrerCoins": 40, "refereeCoins": 30, "dailyCap": 5, "lifetimeCap": 50}
	for k, v := range over {
		body[k] = v
	}
	e.must(200, "PUT", "/v1/admin/referrals/settings", tok, body, nil)
}

func (e *env) adminReferrals(tok, query string) refList {
	e.t.Helper()
	var l refList
	e.must(200, "GET", "/v1/admin/referrals"+query, tok, nil, &l)
	return l
}

// --- player rules ----------------------------------------------------------------------------

func TestReferralAuthRequired(t *testing.T) {
	e := newEnv(t)
	for _, r := range [][2]string{
		{"GET", "/v1/referrals/config"}, {"GET", "/v1/referrals/me"}, {"POST", "/v1/referrals/claim"}, {"POST", "/v1/referrals/qualified"},
		{"GET", "/v1/admin/referrals"}, {"GET", "/v1/admin/referrals/settings"}, {"PUT", "/v1/admin/referrals/settings"},
		{"POST", "/v1/admin/referrals/1/revoke"}, {"PATCH", "/v1/admin/referrals/1"},
	} {
		e.must(401, r[0], r[1], "", nil, nil)
	}
	p := e.refUser(1, "Player")
	for _, r := range [][2]string{{"GET", "/v1/admin/referrals"}, {"GET", "/v1/admin/referrals/settings"}} {
		e.must(403, r[0], r[1], p.tok(), nil, nil)
	}
}

func TestReferralConfigDefaultsAndCodes(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	var c struct {
		Enabled                                            bool
		ReferrerCoins, RefereeCoins, DailyCap, LifetimeCap int
	}
	e.must(200, "GET", "/v1/referrals/config", a.tok(), nil, &c)
	if !c.Enabled || c.ReferrerCoins != 40 || c.RefereeCoins != 30 || c.DailyCap != 5 || c.LifetimeCap != 50 {
		t.Fatalf("defaults: %+v", c)
	}
	ca, cb := a.code(), b.code()
	if len(ca) != 8 || ca == cb || a.code() != ca {
		t.Fatalf("codes must be 8 characters, distinct and stable: %q %q", ca, cb)
	}
	if s := a.me(); s.Invited != 0 || s.Invitees == nil || s.ReferredBy != nil || s.LeftTotal != 50 || s.LeftToday != 5 {
		t.Fatalf("empty summary: %+v", s)
	}
}

func TestReferralClaimRules(t *testing.T) {
	e := newEnv(t)
	a, b, c, d := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara"), e.refUser(4, "Old")
	ca := a.code()

	if got := b.claim(409, "!!"); got != "unknown_code" {
		t.Fatalf("malformed code: %q", got)
	}
	if got := b.claim(409, "zzzzzzzz"); got != "unknown_code" {
		t.Fatalf("nobody's code: %q", got)
	}
	if got := a.claim(409, ca); got != "self" {
		t.Fatalf("own code: %q", got)
	}
	d.finishDaily(false)
	if got := d.claim(409, ca); got != "not_new" {
		t.Fatalf("already played: %q", got)
	}

	b.claim(200, "  "+ca+" ") // trimmed
	if got := b.claim(409, c.code()); got != "already" {
		t.Fatalf("a second inviter: %q", got)
	}
	if got := b.claim(409, ca); got != "already" {
		t.Fatalf("the same inviter again: %q", got)
	}
	c.claim(200, ca)

	s := a.me()
	if s.Invited != 2 || s.Qualified != 0 || len(s.Invitees) != 2 || s.Invitees[0].Status != "pending" {
		t.Fatalf("inviter's summary: %+v", s)
	}
	if got := b.me(); got.ReferredBy == nil || *got.ReferredBy != ca {
		t.Fatalf("referredBy: %+v", got.ReferredBy)
	}
	// Nothing is paid by a claim.
	if a.coins() != 50 || b.coins() != 50 {
		t.Fatalf("claiming paid coins: %d %d", a.coins(), b.coins())
	}
}

func TestReferralClaimIsUppercaseTolerant(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	code := a.code()
	up := []byte(code)
	for i := range up {
		if up[i] >= 'a' && up[i] <= 'z' {
			up[i] -= 32
		}
	}
	b.claim(200, string(up))
}

// --- qualifying and paying -------------------------------------------------------------------

func TestReferralPaysBothSidesOnceWhenTheFriendQualifies(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())

	// Neither a verified phone alone nor a Daily alone is enough.
	if b.hint() != 0 {
		t.Fatal("paid before qualifying")
	}
	b.verifyPhone()
	if b.hint() != 0 {
		t.Fatal("paid for a verified phone alone")
	}
	b.finishDaily(false)

	if got := b.hint(); got != 30 {
		t.Fatalf("friend's coins = %d, want 30", got)
	}
	if got := b.hint(); got != 0 {
		t.Fatalf("a repeat paid %d more", got)
	}
	s := a.me()
	if s.Qualified != 1 || s.CoinsEarned != 40 || s.Invitees[0].Status != "rewarded" || s.Invitees[0].RewardedAt == nil || s.LeftTotal != 49 || s.LeftToday != 4 {
		t.Fatalf("inviter's summary: %+v", s)
	}
	if a.coins() != 90 || b.coins() != 80 {
		t.Fatalf("balances: inviter %d (want 90), friend %d (want 80)", a.coins(), b.coins())
	}
	if rows, coins, _ := e.ledger(a.User.ID, "referral"); rows != 1 || coins != 40 {
		t.Fatalf("inviter ledger: %d rows, %d coins", rows, coins)
	}
	if rows, coins, _ := e.ledger(b.User.ID, "referral_welcome"); rows != 1 || coins != 30 {
		t.Fatalf("friend ledger: %d rows, %d coins", rows, coins)
	}
}

func TestReferralAFlaggedDailyDoesNotQualify(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.verifyPhone()
	b.finishDaily(true) // flagged as automated
	if b.hint() != 0 || a.me().Qualified != 0 {
		t.Fatal("a flagged attempt qualified")
	}
}

func TestReferralAnUnfinishedDailyDoesNotQualify(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.verifyPhone()
	e.exec(`INSERT INTO daily_attempts (user_id, day) VALUES ($1, '2026-11-26')`, b.User.ID)
	if b.hint() != 0 || a.me().Qualified != 0 {
		t.Fatal("an unfinished attempt qualified")
	}
}

func TestReferralConcurrentHintsPayOnce(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.qualify()

	var wg sync.WaitGroup
	var mu sync.Mutex
	total := 0
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var out struct {
				Coins int `json:"coins"`
			}
			if e.call("POST", "/v1/referrals/qualified", b.tok(), nil, &out) == 200 {
				mu.Lock()
				total += out.Coins
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if total != 30 {
		t.Fatalf("friend was paid %d across calls, want 30", total)
	}
	if rows, _, _ := e.ledger(a.User.ID, "referral"); rows != 1 {
		t.Fatalf("inviter paid %d times", rows)
	}
	if rows, _, _ := e.ledger(b.User.ID, "referral_welcome"); rows != 1 {
		t.Fatalf("friend paid %d times", rows)
	}
}

func TestReferralInviterIsPaidWhenTheyLookEvenIfTheFriendNeverReports(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.qualify()

	if s := a.me(); s.CoinsEarned != 40 || s.Invitees[0].Status != "rewarded" {
		t.Fatalf("inviter's view: %+v", s)
	}
	// The friend's own coins are still waiting for their hint, and are paid then.
	if b.coins() != 50 {
		t.Fatalf("friend was paid without asking: %d", b.coins())
	}
	if got := b.hint(); got != 30 {
		t.Fatalf("friend's coins = %d", got)
	}
}

func TestReferralSweepPaysEveryoneWhoQualified(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	b.claim(200, a.code())
	c.claim(200, a.code())
	b.qualify() // c has not played

	if err := e.deps.Referrals.Sweep(context.Background()); err != nil {
		t.Fatal(err)
	}
	if a.coins() != 90 || b.coins() != 80 || c.coins() != 50 {
		t.Fatalf("balances after sweep: %d %d %d", a.coins(), b.coins(), c.coins())
	}
	if err := e.deps.Referrals.Sweep(context.Background()); err != nil {
		t.Fatal(err)
	}
	if a.coins() != 90 || b.coins() != 80 {
		t.Fatal("a second sweep paid again")
	}
}

// --- caps, switch, settings ------------------------------------------------------------------

func TestReferralDailyCapHoldsBackThePayoutUntilTomorrow(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	e.setReferralSettings(admin.tok(), map[string]any{"dailyCap": 1})
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	b.claim(200, a.code())
	c.claim(200, a.code())
	b.qualify()
	c.qualify()

	if b.hint() != 30 || c.hint() != 30 {
		t.Fatal("the friends are paid whatever the inviter's cap")
	}
	s := a.me()
	rewarded, qualified := 0, 0
	for _, i := range s.Invitees {
		switch i.Status {
		case "rewarded":
			rewarded++
		case "qualified":
			qualified++
		}
	}
	if rewarded != 1 || qualified != 1 || s.CoinsEarned != 40 || s.LeftToday != 0 || s.LeftTotal != 49 {
		t.Fatalf("after day one: %+v", s)
	}

	e.advance(24 * time.Hour)
	a = e.refUser(1, "Hana") // the day's jump also expired the access token
	s = a.me()
	if s.CoinsEarned != 80 || s.LeftToday != 0 || s.LeftTotal != 48 || s.Qualified != 2 {
		t.Fatalf("the held-back reward should be paid the next day: %+v", s)
	}
	if a.coins() != 130 {
		t.Fatalf("inviter balance %d, want 130", a.coins())
	}
}

func TestReferralLifetimeCapRefusesNewClaims(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	e.setReferralSettings(admin.tok(), map[string]any{"lifetimeCap": 1, "dailyCap": 5})
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	ca := a.code()
	b.claim(200, ca)
	b.qualify()
	b.hint()
	if got := c.claim(409, ca); got != "capped" {
		t.Fatalf("claim past the cap: %q", got)
	}
}

func TestReferralSwitchedOffRefusesClaimsAndPayouts(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	b.claim(200, a.code())
	b.qualify()

	e.setReferralSettings(admin.tok(), map[string]any{"enabled": false})
	if got := c.claim(409, a.code()); got != "disabled" {
		t.Fatalf("claim while off: %q", got)
	}
	if b.hint() != 0 || a.me().CoinsEarned != 0 {
		t.Fatal("paid while switched off")
	}
	// Turned back on, what was earned is paid.
	e.setReferralSettings(admin.tok(), nil)
	if b.hint() != 30 || a.me().CoinsEarned != 40 {
		t.Fatal("not paid after switching back on")
	}
}

func TestReferralSettingsAreAdminOnlyAndValidated(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")

	var s struct {
		Enabled bool
		Limits  struct{ MaxCoins, MaxDailyCap, MaxLifetimeCap int }
	}
	e.must(200, "GET", "/v1/admin/referrals/settings", ed.AccessToken, nil, &s)
	if !s.Enabled || s.Limits.MaxCoins != 1000 || s.Limits.MaxDailyCap != 100 || s.Limits.MaxLifetimeCap != 1000 {
		t.Fatalf("settings: %+v", s)
	}
	ok := map[string]any{"enabled": true, "referrerCoins": 10, "refereeCoins": 5, "dailyCap": 2, "lifetimeCap": 9}
	e.must(403, "PUT", "/v1/admin/referrals/settings", ed.AccessToken, ok, nil)

	for _, bad := range []map[string]any{
		{"enabled": true, "referrerCoins": 1001, "refereeCoins": 5, "dailyCap": 2, "lifetimeCap": 9},
		{"enabled": true, "referrerCoins": -1, "refereeCoins": 5, "dailyCap": 2, "lifetimeCap": 9},
		{"enabled": true, "referrerCoins": 1, "refereeCoins": 5, "dailyCap": 101, "lifetimeCap": 9},
		{"enabled": true, "referrerCoins": 1, "refereeCoins": 5, "dailyCap": 2, "lifetimeCap": 1001},
	} {
		var out apiErr
		e.must(400, "PUT", "/v1/admin/referrals/settings", admin.tok(), bad, &out)
		if out.Error.Code != "referral_invalid" {
			t.Fatalf("code %q", out.Error.Code)
		}
	}
	e.must(200, "PUT", "/v1/admin/referrals/settings", admin.tok(), ok, nil)
	var c struct{ ReferrerCoins, RefereeCoins, DailyCap, LifetimeCap int }
	e.must(200, "GET", "/v1/referrals/config", admin.tok(), nil, &c)
	if c.ReferrerCoins != 10 || c.RefereeCoins != 5 || c.DailyCap != 2 || c.LifetimeCap != 9 {
		t.Fatalf("saved: %+v", c)
	}
}

func TestReferralNewAmountsApplyFromNowOn(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b, c := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara")
	b.claim(200, a.code())
	c.claim(200, a.code())
	b.qualify()
	b.hint()
	e.setReferralSettings(admin.tok(), map[string]any{"referrerCoins": 100, "refereeCoins": 70})
	c.qualify()
	if c.hint() != 70 {
		t.Fatal("the new friend amount did not apply")
	}
	if s := a.me(); s.CoinsEarned != 140 { // 40 paid before the change, 100 after
		t.Fatalf("coins earned = %d, want 140", s.CoinsEarned)
	}
}

// --- staff -----------------------------------------------------------------------------------

func TestReferralStaffListFiltersAndStats(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	ed := e.telegramLogin(901, "ed")
	e.promote(ed.User.ID, "editor")
	a, b, c, d := e.refUser(1, "Hana"), e.refUser(2, "Dawit"), e.refUser(3, "Sara"), e.refUser(4, "Zed")
	b.claim(200, a.code())
	c.claim(200, a.code())
	d.claim(200, a.code())
	b.qualify()
	b.hint()

	all := e.adminReferrals(ed.AccessToken, "") // an editor may read
	if len(all.Referrals) != 3 || all.Total != 3 || all.Stats.Invited != 3 || all.Stats.Rewarded != 1 || all.Stats.Qualified != 1 || all.Stats.CoinsPaid != 40 || all.Stats.Flagged != 0 {
		t.Fatalf("list: %+v", all)
	}
	if all.Referrals[0].RefereeID != d.User.ID { // newest first
		t.Fatalf("order: %+v", all.Referrals)
	}
	if got := e.adminReferrals(admin.tok(), "?status=rewarded"); len(got.Referrals) != 1 || got.Referrals[0].RefereeID != b.User.ID || got.Stats.Invited != 3 {
		t.Fatalf("status filter (stats stay whole-program): %+v", got)
	}
	if got := e.adminReferrals(admin.tok(), "?q=sara"); len(got.Referrals) != 1 || got.Referrals[0].RefereeID != c.User.ID {
		t.Fatalf("name search: %+v", got)
	}
	if got := e.adminReferrals(admin.tok(), fmt.Sprintf("?q=%d", d.User.ID)); len(got.Referrals) != 1 || got.Referrals[0].RefereeID != d.User.ID {
		t.Fatalf("id search: %+v", got)
	}
	if got := e.adminReferrals(admin.tok(), "?status=revoked"); len(got.Referrals) != 0 || got.Referrals == nil {
		t.Fatalf("empty must be [] not null: %+v", got)
	}

	// An editor can't change anything.
	e.must(403, "POST", "/v1/admin/referrals/1/revoke", ed.AccessToken, map[string]string{"note": "x"}, nil)
	e.must(403, "PATCH", "/v1/admin/referrals/1", ed.AccessToken, map[string]any{"flagged": true}, nil)
}

func TestReferralFlagAndUnflag(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	id := e.adminReferrals(admin.tok(), "").Referrals[0].ID

	var r refRow
	e.must(200, "PATCH", fmt.Sprintf("/v1/admin/referrals/%d", id), admin.tok(), map[string]any{"flagged": true}, &r)
	if !r.Flagged || r.FlagReason == nil {
		t.Fatalf("flagged: %+v", r)
	}
	if got := e.adminReferrals(admin.tok(), "?flagged=true"); len(got.Referrals) != 1 || got.Stats.Flagged != 1 {
		t.Fatalf("flagged filter: %+v", got)
	}
	e.must(200, "PATCH", fmt.Sprintf("/v1/admin/referrals/%d", id), admin.tok(), map[string]any{"flagged": false}, &r)
	if r.Flagged || r.FlagReason != nil {
		t.Fatalf("cleared: %+v", r)
	}
	e.must(400, "PATCH", fmt.Sprintf("/v1/admin/referrals/%d", id), admin.tok(), map[string]any{}, nil)
	e.must(404, "PATCH", "/v1/admin/referrals/999", admin.tok(), map[string]any{"flagged": true}, nil)
	e.must(404, "PATCH", "/v1/admin/referrals/abc", admin.tok(), map[string]any{"flagged": true}, nil)

	// Flagging never touches coins.
	b.qualify()
	b.hint()
	if a.coins() != 90 {
		t.Fatalf("a flag blocked a payout: %d", a.coins())
	}
}

func TestReferralBurstOfInvitesIsFlagged(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a := e.refUser(1, "Hana")
	code := a.code()
	for i := range 10 {
		e.refUser(int64(100+i), fmt.Sprintf("Friend %d", i)).claim(200, code)
	}
	got := e.adminReferrals(admin.tok(), "")
	flagged := 0
	for _, r := range got.Referrals {
		if r.Flagged {
			flagged++
			if r.FlagReason == nil {
				t.Fatal("a flag needs a reason")
			}
		}
	}
	if flagged != 1 || got.Stats.Flagged != 1 {
		t.Fatalf("flagged %d of 10, stats %d; only the invite that makes the burst should be", flagged, got.Stats.Flagged)
	}
}

func TestReferralRevokeTakesTheInvitersCoinsBackAndEndsIt(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.qualify()
	b.hint()
	if a.coins() != 90 {
		t.Fatalf("setup: %d", a.coins())
	}
	id := e.adminReferrals(admin.tok(), "").Referrals[0].ID
	path := fmt.Sprintf("/v1/admin/referrals/%d/revoke", id)

	var out apiErr
	e.must(400, "POST", path, admin.tok(), map[string]string{"note": "  "}, &out)
	if out.Error.Code != "note_invalid" {
		t.Fatalf("a note is required: %q", out.Error.Code)
	}
	e.must(404, "POST", "/v1/admin/referrals/999/revoke", admin.tok(), map[string]string{"note": "x"}, nil)

	var r refRow
	e.must(200, "POST", path, admin.tok(), map[string]string{"note": "Same phone as the inviter"}, &r)
	if r.Status != "revoked" || r.CoinsPaid != 0 {
		t.Fatalf("revoked row: %+v", r)
	}
	if a.coins() != 50 || b.coins() != 80 { // the friend keeps theirs
		t.Fatalf("balances after revoke: inviter %d (want 50), friend %d (want 80)", a.coins(), b.coins())
	}
	if rows, coins, _ := e.ledger(a.User.ID, "referral_revoke"); rows != 1 || coins != -40 {
		t.Fatalf("revoke ledger: %d rows, %d coins", rows, coins)
	}
	e.must(409, "POST", path, admin.tok(), map[string]string{"note": "again"}, &out)
	if out.Error.Code != "referral_settled" {
		t.Fatalf("second revoke: %q", out.Error.Code)
	}
	// A revoked referral is never paid again, even by a sweep, and the player doesn't see "revoked".
	if err := e.deps.Referrals.Sweep(context.Background()); err != nil {
		t.Fatal(err)
	}
	if a.coins() != 50 {
		t.Fatal("a revoked referral was paid again")
	}
	if s := a.me(); s.Invitees[0].Status != "qualified" || s.CoinsEarned != 0 {
		t.Fatalf("player's view of a revoked referral: %+v", s.Invitees)
	}
}

func TestReferralRevokeOnlyTakesWhatTheInviterStillHas(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.qualify()
	b.hint()
	e.exec(`UPDATE wallets SET coins = 15 WHERE user_id = $1`, a.User.ID) // spent most of it
	id := e.adminReferrals(admin.tok(), "").Referrals[0].ID
	var r refRow
	e.must(200, "POST", fmt.Sprintf("/v1/admin/referrals/%d/revoke", id), admin.tok(), map[string]string{"note": "fraud"}, &r)
	if a.coins() != 0 {
		t.Fatalf("balance %d, want 0 (coins never go negative)", a.coins())
	}
	if r.CoinsPaid != 25 {
		t.Fatalf("coinsPaid should show what could not be taken back: %d", r.CoinsPaid)
	}
}

func TestReferralRevokeBeforeQualifyingPaysNothingLater(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	id := e.adminReferrals(admin.tok(), "").Referrals[0].ID
	e.must(200, "POST", fmt.Sprintf("/v1/admin/referrals/%d/revoke", id), admin.tok(), map[string]string{"note": "fake account"}, nil)
	b.qualify()
	if b.hint() != 0 || a.me().CoinsEarned != 0 || a.coins() != 50 || b.coins() != 50 {
		t.Fatal("a revoked referral paid")
	}
}

func TestReferralAuditTrail(t *testing.T) {
	e := newEnv(t)
	admin := e.admin(900)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	b.qualify()
	b.hint()
	id := e.adminReferrals(admin.tok(), "").Referrals[0].ID
	e.must(200, "POST", fmt.Sprintf("/v1/admin/referrals/%d/revoke", id), admin.tok(), map[string]string{"note": "checked"}, nil)

	rows, err := e.pool.Query(context.Background(), `SELECT action, actor_id, note FROM referral_events WHERE referral_id = $1 ORDER BY id`, id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var action, note string
		var actor *int64
		if err := rows.Scan(&action, &actor, &note); err != nil {
			t.Fatal(err)
		}
		if action == "revoked" && (actor == nil || *actor != admin.User.ID || note != "checked") {
			t.Fatalf("revoke event: actor %v note %q", actor, note)
		}
		if action != "revoked" && actor != nil {
			t.Fatalf("%s should be a system event", action)
		}
		got = append(got, action)
	}
	want := []string{"claimed", "qualified", "referee_paid", "rewarded", "revoked"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("events %v, want %v", got, want)
	}
}

func TestReferralDeletedInviterIsNotPaid(t *testing.T) {
	e := newEnv(t)
	a, b := e.refUser(1, "Hana"), e.refUser(2, "Dawit")
	b.claim(200, a.code())
	e.exec(`UPDATE users SET status = 'deleted' WHERE id = $1`, a.User.ID)
	b.qualify()
	if got := b.hint(); got != 30 {
		t.Fatalf("the friend is still paid: %d", got)
	}
	if rows, _, _ := e.ledger(a.User.ID, "referral"); rows != 0 {
		t.Fatal("a deleted inviter was paid")
	}
}
