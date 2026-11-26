package auth

import (
	"strconv"
	"strings"
	"testing"
	"time"
)

const botToken = "123456:TEST-token"

func initData(t *testing.T, authDate time.Time, user string) string {
	t.Helper()
	return SignInitData(map[string]string{
		"auth_date": strconv.FormatInt(authDate.Unix(), 10),
		"query_id":  "AAH",
		"user":      user,
	}, botToken)
}

func TestVerifyInitData(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	// Telegram ids above 2^31 must survive (this machine's Go is 32-bit).
	user := `{"id":7123456789,"first_name":"Abebe","username":"abebe"}`

	u, ok := VerifyInitData(initData(t, now.Add(-time.Hour), user), botToken, now)
	if !ok || u.ID != 7123456789 || u.Username != "abebe" {
		t.Fatalf("valid data rejected: %+v %v", u, ok)
	}

	cases := map[string]string{
		"wrong bot":    SignInitData(map[string]string{"auth_date": strconv.FormatInt(now.Unix(), 10), "user": user}, "999:other"),
		"expired":      initData(t, now.Add(-25*time.Hour), user),
		"future":       initData(t, now.Add(10*time.Minute), user),
		"no user":      initData(t, now, ""),
		"tampered":     strings.Replace(initData(t, now, user), "Abebe", "Kebede", 1),
		"empty":        "",
		"garbage hash": "auth_date=1&hash=zz",
	}
	for name, data := range cases {
		if _, ok := VerifyInitData(data, botToken, now); ok {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestNormalizePhone(t *testing.T) {
	good := map[string]string{
		"+251911223344":      "+251911223344",
		"251911223344":       "+251911223344",
		"0911223344":         "+251911223344",
		"911223344":          "+251911223344",
		"+251 91 122 3344":   "+251911223344",
		"0711-22-33-44":      "+251711223344",
		" +251-711-223-344 ": "+251711223344",
	}
	for in, want := range good {
		if got, ok := NormalizePhone(in); !ok || got != want {
			t.Errorf("%q: got %q %v, want %q", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "12345", "+1 202 555 0100", "0811223344", "+25191122334", "91122334a", "++251911223344"} {
		if got, ok := NormalizePhone(bad); ok {
			t.Errorf("%q accepted as %q", bad, got)
		}
	}
}

func TestOTPHash(t *testing.T) {
	secret := []byte("s3cret-s3cret-s3cret-s3cret-s3cret")
	code := NewOTPCode()
	if len(code) != OTPLength {
		t.Fatalf("code %q", code)
	}
	h := HashOTP(secret, "+251911223344", code)
	if !OTPMatches(secret, "+251911223344", code, h) {
		t.Fatal("own code rejected")
	}
	if OTPMatches(secret, "+251911223345", code, h) {
		t.Fatal("code accepted for another phone")
	}
	if OTPMatches([]byte("other-secret-other-secret-other!!"), "+251911223344", code, h) {
		t.Fatal("code accepted under another secret")
	}
}

func TestAccessTokens(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	tok := NewTokens([]byte("0123456789abcdef0123456789abcdef"))
	tok.SetClock(func() time.Time { return now })
	raw, _, err := tok.Access(7123456789, RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	if id, err := tok.ParseAccess(raw); err != nil || id != 7123456789 {
		t.Fatalf("parse: %d %v", id, err)
	}
	other := NewTokens([]byte("ffffffffffffffffffffffffffffffff"))
	other.SetClock(func() time.Time { return now })
	if _, err := other.ParseAccess(raw); err == nil {
		t.Fatal("token accepted under another secret")
	}
	tok.SetClock(func() time.Time { return now.Add(AccessTTL + time.Second) })
	if _, err := tok.ParseAccess(raw); err == nil {
		t.Fatal("expired token accepted")
	}
}
