package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// CodeSender delivers a one-time code. telegramID is the account the phone belongs to; it is 0 when
// that is not known, which only happens with ConsoleSender.
type CodeSender interface {
	SendCode(ctx context.Context, phone string, telegramID int64, code string) error
}

// ConsoleSender writes codes to the log. For development: the config refuses it in prod.
type ConsoleSender struct{}

func (ConsoleSender) SendCode(ctx context.Context, phone string, _ int64, code string) error {
	slog.WarnContext(ctx, "DEV: one-time code (not sent)", "phone", phone, "code", code)
	return nil
}

const telegramSendTimeout = 10 * time.Second

// TelegramSender has our bot send the code to the account's chat.
type TelegramSender struct {
	base, token string
	client      *http.Client
}

func NewTelegramSender(base, token string) *TelegramSender {
	return &TelegramSender{base: base, token: token, client: &http.Client{Timeout: telegramSendTimeout}}
}

// SendCode returns at once and sends in the background: waiting for Telegram would make requests for
// staff phones slower than others, which shows who is staff. A failure only reaches the log, for the
// same reason, and the log line never holds the code, the phone or the bot token.
func (t *TelegramSender) SendCode(ctx context.Context, _ string, telegramID int64, code string) error {
	ctx = context.WithoutCancel(ctx)
	go func() {
		if err := t.send(ctx, telegramID, code); err != nil {
			slog.ErrorContext(ctx, "could not send a sign-in code by Telegram", "telegramId", telegramID, "err", err)
		}
	}()
	return nil
}

func (t *TelegramSender) send(ctx context.Context, chatID int64, code string) error {
	return t.post(ctx, map[string]any{
		"chat_id":    chatID,
		"parse_mode": "HTML",
		"text": fmt.Sprintf("Laynot admin sign-in code: <code>%s</code>\n\nIt works for %d minutes. "+
			"Never share it. If you didn't ask for it, ignore this message.", code, int(OTPTTL.Minutes())),
	})
}

// ErrChatUnavailable means the bot can't write to that person: they blocked it or never started it.
// Trying again won't help.
var ErrChatUnavailable = errors.New("the bot can't write to this person")

// SendMessage sends plain text and waits for Telegram's answer. Its errors never hold the bot token.
func (t *TelegramSender) SendMessage(ctx context.Context, chatID int64, text string) error {
	return t.post(ctx, map[string]any{"chat_id": chatID, "text": text})
}

func (t *TelegramSender) post(ctx context.Context, message map[string]any) error {
	body, err := json.Marshal(message)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.base+"/bot"+t.token+"/sendMessage", bytes.NewReader(body))
	if err != nil {
		return errors.New("bad Telegram address") // err quotes the address, which holds the token
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := t.client.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) { // same: keep only the cause
			return ue.Err
		}
		return errors.New("network error")
	}
	defer res.Body.Close()
	var reply struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&reply); err != nil {
		return fmt.Errorf("bad reply (HTTP %d)", res.StatusCode)
	}
	if !reply.OK {
		if res.StatusCode == http.StatusForbidden || strings.Contains(strings.ToLower(reply.Description), "chat not found") {
			return fmt.Errorf("%w (HTTP %d): %s", ErrChatUnavailable, res.StatusCode, reply.Description)
		}
		return fmt.Errorf("telegram refused (HTTP %d): %s", res.StatusCode, reply.Description)
	}
	return nil
}
