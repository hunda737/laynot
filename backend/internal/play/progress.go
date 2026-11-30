package play

import "math/bits"

// Level progression, in Auto mode only. The window is the player's last WindowSize answers at
// their own level; the warm-up and stretch questions don't count, so they can't skew it.
const (
	WindowSize = 10
	UpAt       = 8 // correct out of the window to move up
	DownAt     = 3 // correct out of the window, or fewer, to move down
)

const windowMask = 1<<WindowSize - 1

// Window is the recent results at the player's own level: newest in bit 0, N of them (up to WindowSize).
type Window struct {
	Bits int
	N    int
}

// Advance records one answer at the player's own level and returns the new level, the new window and
// "up", "down" or "" for a change. A level change starts a fresh window.
func Advance(level string, w Window, correct bool) (string, Window, string) {
	b := (w.Bits << 1) & windowMask
	if correct {
		b |= 1
	}
	n := min(w.N+1, WindowSize)
	w = Window{Bits: b, N: n}
	if n < WindowSize {
		return level, w, ""
	}
	right := bits.OnesCount(uint(b))
	i := levelIndex(level)
	switch {
	case right >= UpAt && i < len(levels)-1:
		return levels[i+1], Window{}, "up"
	case right <= DownAt && i > 0:
		return levels[i-1], Window{}, "down"
	}
	return level, w, ""
}
