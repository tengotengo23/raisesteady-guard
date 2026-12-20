package store

import (
	"path/filepath"
	"raisesteady-guard/agent/internal/core"
	"testing"
	"time"
)

func TestConcurrentFinishPersists(t *testing.T) {
	now := time.Date(2026, 12, 20, 23, 58, 11, 0, time.UTC)
	clock := func() time.Time { return now }
	path := filepath.Join(t.TempDir(), "usage.json")
	s, err := Open(path, clock)
	if err != nil {
		t.Fatal(err)
	}
	a := core.Account{SID: "a", Settings: core.Settings{FinishSelf: true, VideoMin: 1, BrowseMin: 30}}
	s.AddUsage("a", Usage{Browser: "chrome", VideoSec: 60})
	day := DayKey(now)
	results := make(chan bool, 12)
	for i := 0; i < cap(results); i++ {
		go func() { results <- s.StartFinish(a, day, 5, true, "") }()
	}
	hits := 0
	for i := 0; i < cap(results); i++ {
		if <-results {
			hits++
		}
	}
	if hits != 1 {
		t.Fatal(hits)
	}
	s, err = Open(path, clock)
	if err != nil {
		t.Fatal(err)
	}
	d := s.Today("a")
	if d.FinishStep != 1 || d.FinishUntil != now.Add(109*time.Second).UnixMilli() || s.StartFinish(a, day, 3, true, "") {
		t.Fatal(d)
	}
	now = now.Add(109 * time.Second)
	s.AddUsage("a", Usage{Browser: "chrome", VideoSec: 60})
	if s.Today("a").Finish(a, now).Next != 5 || s.StartFinish(a, day, 5, true, "") {
		t.Fatal("stale date")
	}
}
