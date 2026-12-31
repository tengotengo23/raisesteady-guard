package api

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// The running service compares plain wall-clock times: Agent.Local drops the
// elapsed time that Go keeps beside them. The test clock here does the same.
func pageOpen(t *testing.T, move time.Duration) bool {
	t.Helper()
	r := newRig(t) // Tuesday 15:00, wall clock only
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	open := func() bool {
		return strings.Contains(b.send("GET", "/parent", nil, "").Body.String(), "/parent/logout")
	}
	if !open() {
		t.Fatal("not signed in")
	}
	r.now = r.now.Add(move)
	return open()
}

func TestWallClockSessionEndsAfterASleep(t *testing.T) {
	if !pageOpen(t, 9*time.Minute) {
		t.Fatal("signed out too early")
	}
	if pageOpen(t, 11*time.Minute) {
		t.Fatal("open although the clock went on for eleven minutes")
	}
}

func TestWallClockSessionAndAClockSetBack(t *testing.T) {
	// Eleven minutes pass and the clock is set back by an hour meanwhile.
	if pageOpen(t, 11*time.Minute-time.Hour) {
		t.Fatal("a clock set back keeps the parent page open past the ten minutes")
	}
}
