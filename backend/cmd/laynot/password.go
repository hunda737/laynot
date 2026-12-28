package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// askPassword reads a new password twice without showing it. When input is not a terminal it reads one line.
func askPassword(ctx context.Context) (string, error) {
	in := bufio.NewReader(os.Stdin)
	info, err := os.Stdin.Stat()
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeCharDevice == 0 {
		return readLine(ctx, in)
	}
	echo := func(mode string) error {
		cmd := exec.Command("stty", mode)
		cmd.Stdin = os.Stdin
		return cmd.Run()
	}
	if err := echo("-echo"); err != nil {
		fmt.Fprintln(os.Stderr, "Careful: this terminal will show the password while you type.")
	} else {
		defer func() { _ = echo("echo") }()
	}
	ask := func(label string) (string, error) {
		fmt.Fprint(os.Stderr, label)
		s, err := readLine(ctx, in)
		fmt.Fprintln(os.Stderr)
		return s, err
	}
	first, err := ask("New password (10 characters or more, it is not shown): ")
	if err != nil {
		return "", err
	}
	again, err := ask("The same password again: ")
	if err != nil {
		return "", err
	}
	if first != again {
		return "", errors.New("the two passwords are different, nothing was changed")
	}
	return first, nil
}

// readLine gives up when ctx ends, so Ctrl+C works and the terminal is put back as it was.
func readLine(ctx context.Context, in *bufio.Reader) (string, error) {
	type result struct {
		line string
		err  error
	}
	got := make(chan result, 1)
	go func() {
		line, err := in.ReadString('\n')
		got <- result{strings.TrimRight(line, "\r\n"), err}
	}()
	select {
	case r := <-got:
		if r.line != "" {
			return r.line, nil
		}
		return "", r.err
	case <-ctx.Done():
		return "", errors.New("stopped, nothing was changed")
	}
}
