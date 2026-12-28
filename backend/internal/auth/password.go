package auth

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	PasswordMin = 10
	PasswordMax = 128

	// passwordRounds follows OWASP's advice for PBKDF2 with SHA-256. Each hash stores its own count, so
	// raising this doesn't break existing passwords.
	passwordRounds = 600_000
	passwordScheme = "pbkdf2-sha256"
	passwordKeyLen = 32
)

// hashing limits how many passwords are worked on at once: each one takes a core for a while, and other
// services share the server.
var hashing = make(chan struct{}, 2)

var usernameRE = regexp.MustCompile(`^[a-z0-9._-]{3,32}$`)

// NormalizeUsername lower-cases a username. ok is false when it can't be one.
func NormalizeUsername(s string) (string, bool) {
	s = strings.ToLower(strings.TrimSpace(s))
	return s, usernameRE.MatchString(s)
}

// obvious are the first guesses anybody would try that are long enough to pass the length rule.
var obvious = map[string]bool{
	"password123": true, "password1234": true, "password12345": true, "passw0rd123": true, "1234567890": true,
	"0123456789": true, "0987654321": true, "12345678910": true, "123456789012": true, "qwertyuiop": true,
	"qwerty12345": true, "qwerty123456": true, "administrator": true, "adminadmin": true, "admin12345": true,
	"admin123456": true, "laynotadmin": true, "adminlaynot": true, "laynot12345": true, "letmein123": true,
	"iloveyou123": true, "welcome123": true, "changeme123": true,
}

// PasswordProblem says in plain words why a password can't be used, or "" when it can.
func PasswordProblem(username, password string) string {
	n := utf8.RuneCountInString(password)
	if n < PasswordMin || n > PasswordMax {
		return fmt.Sprintf("the password must be %d to %d characters", PasswordMin, PasswordMax)
	}
	low := strings.ToLower(password)
	if base := strings.TrimRight(low, "0123456789!."); base == username || low == username {
		return "the password is too close to the username"
	}
	first, _ := utf8.DecodeRuneInString(low)
	if obvious[low] || strings.Trim(low, string(first)) == "" {
		return "that password is too easy to guess"
	}
	return ""
}

func derive(ctx context.Context, password string, salt []byte, rounds, size int) ([]byte, error) {
	select {
	case hashing <- struct{}{}:
		defer func() { <-hashing }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return pbkdf2.Key(sha256.New, password, salt, rounds, size)
}

// HashPassword returns what to store for a password.
func HashPassword(ctx context.Context, password string) (string, error) {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	key, err := derive(ctx, password, salt, passwordRounds, passwordKeyLen)
	if err != nil {
		return "", err
	}
	b64 := base64.RawStdEncoding
	return fmt.Sprintf("%s$%d$%s$%s", passwordScheme, passwordRounds, b64.EncodeToString(salt), b64.EncodeToString(key)), nil
}

// PasswordMatches checks a password against a stored hash. With an empty hash (no such login) it does the
// same work and says no, so the time taken doesn't tell which usernames exist.
func PasswordMatches(ctx context.Context, password, stored string) (bool, error) {
	if stored == "" {
		_, err := derive(ctx, password, make([]byte, 16), passwordRounds, passwordKeyLen)
		return false, err
	}
	parts := strings.Split(stored, "$")
	if len(parts) != 4 || parts[0] != passwordScheme {
		return false, fmt.Errorf("unknown password hash format")
	}
	rounds, err1 := strconv.Atoi(parts[1])
	salt, err2 := base64.RawStdEncoding.DecodeString(parts[2])
	want, err3 := base64.RawStdEncoding.DecodeString(parts[3])
	if err1 != nil || err2 != nil || err3 != nil || rounds < 1 || len(want) == 0 {
		return false, fmt.Errorf("damaged password hash")
	}
	got, err := derive(ctx, password, salt, rounds, len(want))
	return err == nil && subtle.ConstantTimeCompare(got, want) == 1, err
}
