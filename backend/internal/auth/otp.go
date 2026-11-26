package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"fmt"
	"log/slog"
	"math/big"
	"strings"
	"time"
)

const (
	OTPLength      = 6
	OTPTTL         = 5 * time.Minute
	OTPMaxAttempts = 5
)

// NormalizePhone turns an Ethiopian mobile number into E.164 (+2519XXXXXXXX or +2517XXXXXXXX).
// It accepts +251…, 251…, 0… and the bare nine digits the app stores, with spaces or dashes.
func NormalizePhone(raw string) (string, bool) {
	var b strings.Builder
	for i, r := range strings.TrimSpace(raw) {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '+' && i == 0:
		case r == ' ' || r == '-' || r == '(' || r == ')':
		default:
			return "", false
		}
	}
	d := b.String()
	switch {
	case len(d) == 12 && strings.HasPrefix(d, "251"):
		d = d[3:]
	case len(d) == 10 && strings.HasPrefix(d, "0"):
		d = d[1:]
	}
	if len(d) != 9 || (d[0] != '9' && d[0] != '7') {
		return "", false
	}
	return "+251" + d, true
}

// NewOTPCode returns a random six-digit code.
func NewOTPCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		panic(err)
	}
	return fmt.Sprintf("%06d", n.Int64())
}

// HashOTP binds a code to its phone and a server secret, so a leaked table can't be checked offline.
func HashOTP(secret []byte, phone, code string) []byte {
	return hmacSHA256(secret, []byte(phone+":"+code))
}

func OTPMatches(secret []byte, phone, code string, hash []byte) bool {
	return hmac.Equal(HashOTP(secret, phone, code), hash)
}

// SMSSender delivers an OTP. Real providers are added later; ConsoleSender is for development.
type SMSSender interface {
	SendOTP(ctx context.Context, phone, code string) error
}

type ConsoleSender struct{}

func (ConsoleSender) SendOTP(ctx context.Context, phone, code string) error {
	slog.WarnContext(ctx, "DEV SMS: one-time code (not sent)", "phone", phone, "code", code)
	return nil
}
