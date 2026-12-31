package winsys

import (
	"sync"
	"time"
)

const (
	// Each question starts a small program, so one answer serves for a while.
	askEvery = 5 * time.Second
	// The input can be a moment newer than the question, or carry a count that
	// the sending program chose. Up to ten seconds ahead, it happened just now.
	justAhead = 10_000 // ms
)

// lastInput turns Windows' answers about the last key press or mouse move into
// times. Windows counts in milliseconds since the computer started, in 32 bits:
// the count begins again after 49.7 days.
type lastInput struct {
	mu    sync.Mutex
	id    uint32 // the session and its sign-in
	logon int64
	count uint32
	at    time.Time // of the input; zero: not known
	asked time.Time
}

// read returns when the keyboard or mouse was last used in the session, or the
// zero time if that cannot be learned. ask returns the count of the last input
// and the count of the moment just before it was asked. fresh asks in any case.
func (l *lastInput) read(id uint32, logon int64, now time.Time, fresh bool, ask func() (last, count uint32, ok bool)) time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	same := l.id == id && l.logon == logon && !l.at.IsZero()
	if same && !fresh && now.Sub(l.asked) < askEvery {
		return l.at
	}
	last, count, ok := ask()
	if !ok {
		l.at = time.Time{}
		return l.at
	}
	idle := count - last
	if last-count < justAhead {
		idle = 0
	}
	at := now.Add(-time.Duration(idle) * time.Millisecond)
	// The two clocks differ by some milliseconds from one question to the next.
	// The same input keeps its time, and a person's last input never moves back.
	if same && (last == l.count || at.Before(l.at)) {
		at = l.at
	}
	l.id, l.logon, l.count, l.at, l.asked = id, logon, last, at, now
	return at
}
