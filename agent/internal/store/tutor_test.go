package store

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestProgressAndRetention(t *testing.T) {
	now := time.Date(2026, 12, 28, 15, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	file := filepath.Join(t.TempDir(), "usage.json")
	st, err := Open(file, clock)
	if err != nil {
		t.Fatal(err)
	}
	event := func(name string) Progress { return st.Tutor("a", "groups", name) }
	if p := event("hinted"); p.Guided != 1 || p.Hinted != 1 || p.Checks != 0 {
		t.Fatal(p)
	}
	if p := event("retry"); p.Mode != "steps" || p.First != 0 || p.Checks != 1 {
		t.Fatal(p)
	}
	for i := 0; i < 3; i++ {
		event("first")
	}
	if p := event("plan"); p.Mode != "stretch" || p.Due || p.Reviews != 0 {
		t.Fatal(p)
	}
	if p := st.Tutor("b", "groups", "plan"); p.Checks != 0 {
		t.Fatal("other account")
	}
	if p := st.Tutor("a", "count", "plan"); p.Checks != 0 {
		t.Fatal("other skill")
	}
	now = now.AddDate(0, 0, 1)
	if !event("plan").Due {
		t.Fatal("missing review")
	}
	event("reviewRetry")
	if p := event("reviewFirst"); p.Due || p.Reviews != 1 || p.Remembered != 0 {
		t.Fatal(p)
	}
	if err = st.Save(); err != nil {
		t.Fatal(err)
	}
	now = now.AddDate(0, 0, 6)
	st, err = Open(file, clock)
	if err != nil {
		t.Fatal(err)
	}
	if p := event("plan"); !p.Due || p.Checks != 2 || p.Guided != 0 {
		t.Fatal(p)
	}
	now = now.AddDate(0, 0, 1)
	st, err = Open(file, clock)
	if err != nil {
		t.Fatal(err)
	}
	if p := event("plan"); p.Due || p.Checks != 0 {
		t.Fatal(p)
	}
	if err = st.Save(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(file)
	if err != nil || bytes.Contains(b, []byte("tutor")) {
		t.Fatal("progress not pruned")
	}
}
