package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type sentMessage struct {
	path string
	body struct {
		ChatID int64  `json:"chat_id"`
		Text   string `json:"text"`
	}
}

func TestTelegramSenderSendsToTheChatWithoutWaiting(t *testing.T) {
	got := make(chan sentMessage, 1)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m := sentMessage{path: r.URL.Path}
		_ = json.NewDecoder(r.Body).Decode(&m.body)
		got <- m
		<-release
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	defer close(release)

	// Telegram hangs and the request that asked ends: the caller returns and the message still goes out.
	ctx, cancel := context.WithCancel(context.Background())
	if err := NewTelegramSender(srv.URL, botToken).SendCode(ctx, "+251911223344", 7123456789, "123456"); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case m := <-got:
		if m.path != "/bot"+botToken+"/sendMessage" || m.body.ChatID != 7123456789 || !strings.Contains(m.body.Text, "123456") {
			t.Fatalf("sent %+v", m)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("nothing sent")
	}
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func TestTelegramSenderFailuresKeepSecretsOutOfTheLog(t *testing.T) {
	log := &lockedBuffer{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(log, nil)))
	defer slog.SetDefault(old)

	refuses := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(403)
		_, _ = w.Write([]byte(`{"ok":false,"description":"Forbidden: bot was blocked by the user"}`))
	}))
	defer refuses.Close()
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()

	for i, base := range []string{refuses.URL, down.URL, "http://bad host"} {
		_ = NewTelegramSender(base, botToken).SendCode(context.Background(), "+251911223344", 42, "987654")
		deadline := time.Now().Add(15 * time.Second)
		for strings.Count(log.String(), "could not send") <= i {
			if time.Now().After(deadline) {
				t.Fatalf("%s: failure not logged", base)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	out := log.String()
	if !strings.Contains(out, "bot was blocked") || !strings.Contains(out, "telegramId=42") {
		t.Errorf("log doesn't say what went wrong: %s", out)
	}
	for _, secret := range []string{"987654", "911223344", botToken, "TEST-token"} {
		if strings.Contains(out, secret) {
			t.Errorf("log holds %q: %s", secret, out)
		}
	}
}

func TestSendMessageTellsBlockedFromBroken(t *testing.T) {
	for _, c := range []struct {
		status      int
		body        string
		ok, blocked bool
	}{
		{200, `{"ok":true}`, true, false},
		{403, `{"ok":false,"description":"Forbidden: bot was blocked by the user"}`, false, true},
		{400, `{"ok":false,"description":"Bad Request: chat not found"}`, false, true},
		{429, `{"ok":false,"description":"Too Many Requests"}`, false, false},
		{502, `<html>`, false, false},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte(c.body))
		}))
		err := NewTelegramSender(srv.URL, botToken).SendMessage(context.Background(), 42, "hello")
		srv.Close()
		if (err == nil) != c.ok || errors.Is(err, ErrChatUnavailable) != c.blocked {
			t.Errorf("HTTP %d: %v", c.status, err)
		}
		if err != nil && strings.Contains(err.Error(), "TEST-token") {
			t.Errorf("the error holds the token: %v", err)
		}
	}
}
