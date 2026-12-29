// Command laynot runs the Laynot backend.
//
//	laynot serve                         start the HTTP API (applies pending migrations first)
//	laynot migrate [up|status]           apply or list schema migrations
//	laynot seed <file> [--overwrite]     load the question bank exported from the app
//	laynot promote <userID> <role>       set a user's role (player, editor, admin)
//	laynot set-password <name> [userID]  set a portal password (asks for it); a new name becomes an admin
//	laynot daily-check [--send]          say which coming days are approved; --send also tells the staff
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"laynot/backend/internal/auth"
	"laynot/backend/internal/config"
	"laynot/backend/internal/db"
	"laynot/backend/internal/question"
	"laynot/backend/internal/server"
	"laynot/backend/internal/staffalert"
)

const usage = `usage:
  laynot serve
  laynot migrate [up|status]
  laynot seed <file> [--overwrite]
  laynot promote <userID> <player|editor|admin>
  laynot set-password <username> [userID]
  laynot daily-check [--send]`

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo})))
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	if err := config.LoadDotEnv(".env"); err != nil {
		return err
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	switch args[0] {
	case "serve":
		return serve(ctx, cfg, pool)

	case "migrate":
		sub := "up"
		if len(args) > 1 {
			sub = args[1]
		}
		switch sub {
		case "up":
			ran, err := db.Migrate(ctx, pool)
			for _, v := range ran {
				fmt.Println("applied", v)
			}
			if err == nil && len(ran) == 0 {
				fmt.Println("nothing to apply")
			}
			return err
		case "status":
			all, err := db.Status(ctx, pool)
			for _, m := range all {
				state := "pending"
				if m.Applied {
					state = "applied"
				}
				fmt.Printf("%-8s %s\n", state, m.Version)
			}
			return err
		}
		return errors.New(usage)

	case "seed":
		if len(args) < 2 {
			return errors.New(usage)
		}
		overwrite := len(args) > 2 && args[2] == "--overwrite"
		if _, err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		res, err := question.Seed(ctx, pool, args[1], overwrite)
		if err != nil {
			return err
		}
		fmt.Printf("categories: %d, questions inserted: %d, updated: %d, skipped: %d\n",
			res.Categories, res.Inserted, res.Updated, res.Skipped)
		return nil

	case "promote":
		if len(args) != 3 {
			return errors.New(usage)
		}
		id, err := strconv.ParseInt(args[1], 10, 64)
		if err != nil {
			return fmt.Errorf("user id: %w", err)
		}
		role := args[2]
		if role != auth.RolePlayer && role != auth.RoleEditor && role != auth.RoleAdmin {
			return errors.New("role must be player, editor or admin")
		}
		deps := server.NewDeps(pool, cfg, nil) // promoting sends no codes
		if err := deps.Users.Promote(ctx, id, role); err != nil {
			return err
		}
		fmt.Printf("user %d is now %s\n", id, role)
		return nil

	case "set-password":
		if len(args) != 2 && len(args) != 3 {
			return errors.New(usage)
		}
		name, ok := auth.NormalizeUsername(args[1])
		if !ok {
			return errors.New("the username must be 3 to 32 letters, digits, dots, dashes or underscores")
		}
		var userID int64
		if len(args) == 3 {
			if userID, err = strconv.ParseInt(args[2], 10, 64); err != nil || userID < 1 {
				return errors.New("the user id must be a number")
			}
		}
		if _, err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		password, err := askPassword(ctx)
		if err != nil {
			return err
		}
		id, created, err := server.NewDeps(pool, cfg, nil).Users.SetPasswordCLI(ctx, name, password, userID)
		if err != nil {
			return err
		}
		if created {
			fmt.Printf("created admin account %q (user %d). Sign in to the portal with it.\n", name, id)
		} else {
			fmt.Printf("password set for %q (user %d). Its other sessions were ended.\n", name, id)
		}
		return nil

	case "daily-check":
		if len(args) > 2 || len(args) == 2 && args[1] != "--send" {
			return errors.New(usage)
		}
		deps := server.NewDeps(pool, cfg, nil)
		r, err := deps.Questions.Readiness(ctx)
		if err != nil {
			return err
		}
		fmt.Println(staffalert.Summary(r))
		if len(args) == 1 {
			return nil
		}
		n, err := deps.Alerts.SendNow(ctx)
		if cfg.StaffAlerts == config.StaffAlertsConsole {
			fmt.Printf("\nwritten to the log for %d staff, not sent (STAFF_ALERTS=console)\n", n)
		} else {
			fmt.Printf("\nsent to %d staff\n", n)
		}
		return err
	}
	return errors.New(usage)
}

func serve(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool) error {
	ran, err := db.Migrate(ctx, pool)
	if err != nil {
		return err
	}
	for _, v := range ran {
		slog.Info("applied migration", "version", v)
	}

	var codes auth.CodeSender = auth.ConsoleSender{}
	if cfg.LoginCodes == config.LoginCodesTelegram {
		codes = auth.NewTelegramSender(cfg.TelegramAPI, cfg.BotToken)
	}
	if cfg.BotToken == "" {
		slog.Warn("BOT_TOKEN is not set: Telegram sign-in will reject everyone")
	}
	if cfg.BotAPISecret == "" {
		slog.Warn("BOT_API_SECRET is not set: nobody can share a phone number, so new staff can't sign in to the admin portal")
	}

	deps := server.NewDeps(pool, cfg, codes)
	go runJobs(ctx, deps)
	go runAlerts(ctx, deps)
	// The Live Room clock. When ctx ends it hangs up every room and saves their games, which has to finish
	// before the database is closed.
	roomsCtx, stopRooms := context.WithCancel(ctx)
	roomsDone := make(chan struct{})
	go func() {
		defer close(roomsDone)
		deps.Rooms.Run(roomsCtx)
	}()
	defer func() {
		stopRooms()
		<-roomsDone
	}()

	srv := &http.Server{
		Addr:              net.JoinHostPort(cfg.BindHost, cfg.Port),
		Handler:           server.New(pool, cfg, deps),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	errCh := make(chan error, 1)
	go func() {
		slog.Info("listening", "addr", srv.Addr, "env", cfg.Env)
		errCh <- srv.ListenAndServe()
	}()
	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}

// runJobs does the periodic work: it moves questions to the level real answers say they are. It stops
// when ctx is cancelled. Nothing builds Daily Challenge days: editors pick and approve them.
func runJobs(ctx context.Context, deps *server.Deps) {
	calibrate := func() {
		n, err := deps.Questions.Recalibrate(ctx)
		switch {
		case err != nil && ctx.Err() == nil:
			slog.Error("recalibrating question levels", "err", err)
		case n > 0:
			slog.Info("recalibrated question levels", "changed", n)
		}
	}
	// settle locks in last week's prize winners once the week is over (reading the prizes does the same).
	settle := func() {
		switch settled, err := deps.Prizes.SettleDue(ctx); {
		case err != nil && ctx.Err() == nil:
			slog.Error("settling last week's prizes", "err", err)
		case settled:
			slog.Info("settled last week's prizes")
		}
	}
	// referrals notices friends who qualified and pays inviters whose cap has opened since.
	referrals := func() {
		if err := deps.Referrals.Sweep(ctx); err != nil && ctx.Err() == nil {
			slog.Error("sweeping referrals", "err", err)
		}
	}
	calibrate()
	settle()
	referrals()

	daily := time.NewTicker(24 * time.Hour)
	defer daily.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-daily.C:
			calibrate()
			settle()
			referrals()
		}
	}
}

const alertEvery = 10 * time.Minute

// runAlerts reminds staff about unapproved Daily Challenge days. Each check sends only what is due and
// has not been sent yet.
func runAlerts(ctx context.Context, deps *server.Deps) {
	tick := time.NewTicker(alertEvery)
	defer tick.Stop()
	for {
		if err := deps.Alerts.Run(ctx); err != nil && ctx.Err() == nil {
			slog.Error("reminding staff about the Daily Challenge", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
