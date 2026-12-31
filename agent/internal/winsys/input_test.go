package winsys

import (
	"testing"
	"time"
)

type inputRig struct {
	l     lastInput
	now   time.Time
	count uint32 // the computer's count now
	last  uint32 // the count of the last input
	fail  bool
	asks  int
}

func (r *inputRig) pass(d time.Duration) {
	r.now = r.now.Add(d)
	r.count += uint32(d / time.Millisecond)
}
func (r *inputRig) input()                                   { r.last = r.count }
func (r *inputRig) read(id uint32, logon int64) time.Time    { return r.ask(id, logon, false) }
func (r *inputRig) readNow(id uint32, logon int64) time.Time { return r.ask(id, logon, true) }
func (r *inputRig) ask(id uint32, logon int64, fresh bool) time.Time {
	return r.l.read(id, logon, r.now, fresh, func() (uint32, uint32, bool) {
		r.asks++
		return r.last, r.count, !r.fail
	})
}

func newInputRig(count uint32) *inputRig {
	return &inputRig{now: time.Date(2026, 12, 31, 18, 0, 0, 0, time.UTC), count: count}
}

func TestLastInputTime(t *testing.T) {
	r := newInputRig(5_000_000)
	r.input()
	start := r.now
	r.pass(4 * time.Minute)
	if got := r.read(1, 7); !got.Equal(start) {
		t.Fatalf("last input at %v, want %v", got, start)
	}
	// One question serves for five seconds, however many browsers want to know.
	r.input()
	for range 4 {
		r.pass(time.Second)
		if got := r.read(1, 7); !got.Equal(start) || r.asks != 1 {
			t.Fatalf("after %d questions: %v", r.asks, got)
		}
	}
	r.pass(time.Second)
	if got := r.read(1, 7); r.asks != 2 || !got.Equal(start.Add(4*time.Minute)) {
		t.Fatalf("after %d questions: %v", r.asks, got)
	}
}

// A choice on the parent page must not rest on an answer from before the parent
// came back to the computer.
func TestLastInputAskedNow(t *testing.T) {
	r := newInputRig(5_000_000)
	r.input()
	start := r.now
	r.pass(59 * time.Second)
	if got := r.read(1, 7); !got.Equal(start) {
		t.Fatalf("last input at %v, want %v", got, start)
	}
	r.pass(time.Second)
	r.input()
	r.pass(time.Second)
	if got := r.read(1, 7); r.asks != 1 || !got.Equal(start) {
		t.Fatalf("after %d questions: %v", r.asks, got)
	}
	if got := r.readNow(1, 7); r.asks != 2 || !got.Equal(start.Add(time.Minute)) {
		t.Fatalf("asked now, after %d questions: %v", r.asks, got)
	}
	// The new answer serves everybody else too.
	if got := r.read(1, 7); r.asks != 2 || !got.Equal(start.Add(time.Minute)) {
		t.Fatalf("after %d questions: %v", r.asks, got)
	}
}

// Without a new input the time must stay exactly the same: a time that moves
// back by some milliseconds would end a parent's access.
func TestLastInputStays(t *testing.T) {
	r := newInputRig(90_000)
	r.input()
	r.pass(20 * time.Second)
	first := r.read(2, 1)
	for _, drift := range []uint32{0, 16, ^uint32(15), 3} {
		r.pass(6 * time.Second)
		r.count += drift
		if got := r.read(2, 1); !got.Equal(first) {
			t.Fatalf("drift %d moved the last input by %v", int32(drift), got.Sub(first))
		}
	}
	// An older count from another program does not take a newer input back.
	r.pass(6 * time.Second)
	r.input()
	newer := r.read(2, 1)
	r.pass(6 * time.Second)
	r.last -= 60_000
	if got := r.read(2, 1); !got.Equal(newer) || !newer.After(first) {
		t.Fatalf("the last input moved from %v to %v", newer, got)
	}
}

func TestLastInputCountStartsAgain(t *testing.T) {
	r := newInputRig(^uint32(0) - 1000) // one second before the count is full
	r.input()
	start := r.now
	r.pass(3 * time.Minute)
	if r.count > 1<<20 {
		t.Fatal("the count did not start again")
	}
	if got := r.read(1, 1); !got.Equal(start) {
		t.Fatalf("last input at %v, want %v", got, start)
	}
}

func TestLastInputAhead(t *testing.T) {
	for _, c := range []struct {
		ahead uint32
		idle  bool
	}{{1, false}, {2500, false}, {9999, false}, {60_000, true}, {1 << 31, true}} {
		r := newInputRig(5_000_000)
		r.last = r.count + c.ahead
		got := r.read(1, 1)
		if c.idle != (r.now.Sub(got) > 24*time.Hour) || !c.idle && !got.Equal(r.now) {
			t.Errorf("%d ms ahead: last input %v ago", c.ahead, r.now.Sub(got))
		}
	}
}

func TestLastInputOtherSession(t *testing.T) {
	r := newInputRig(5_000_000)
	r.input()
	r.read(1, 1)
	r.pass(time.Second)
	r.last = r.count - 600_000
	old := r.now.Add(-10 * time.Minute)
	// A new session, and a new sign-in to a session of the same number, start afresh.
	if got := r.read(3, 1); !got.Equal(old) || r.asks != 2 {
		t.Fatalf("another session got %v after %d questions", got, r.asks)
	}
	r.input()
	if got := r.read(3, 2); !got.Equal(r.now) || r.asks != 3 {
		t.Fatalf("another sign-in got %v after %d questions", got, r.asks)
	}
}

func TestLastInputUnknown(t *testing.T) {
	r := newInputRig(5_000_000)
	r.input()
	if r.read(1, 1).IsZero() {
		t.Fatal("not read")
	}
	r.pass(6 * time.Second)
	r.fail = true
	if got := r.read(1, 1); !got.IsZero() {
		t.Fatalf("no answer gave %v", got)
	}
	// A failure is not kept: the next question may get its answer.
	r.fail = false
	if got := r.read(1, 1); got.IsZero() || r.asks != 3 {
		t.Fatalf("after a failure: %v, %d questions", got, r.asks)
	}
}
