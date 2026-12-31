package store

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSearchTopics(t *testing.T) {
	now := time.Date(2026, 11, 4, 15, 0, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), "usage.json")
	s, _ := Open(path, func() time.Time { return now })
	want := func(days int, w map[string]int) {
		t.Helper()
		if got := s.TopicTotals(sid, days); fmt.Sprint(got) != fmt.Sprint(w) {
			t.Fatalf("last %d days: %v, want %v", days, got, w)
		}
	}
	want(7, map[string]int{})
	s.AddTopics(sid, map[string]int{"learning": 5, "nature": 100})
	s.AddTopics(sid, map[string]int{"learning": 10})
	want(7, map[string]int{"learning": 15, "nature": 100})
	// Whatever a caller does, only whole groups of known subjects are kept.
	s.AddTopics(sid, map[string]int{"health": 5, "learning": 3, "nature": -5, "creative": 105, "": 5})
	want(7, map[string]int{"learning": 15, "nature": 100})
	for i := 0; i < 20; i++ {
		s.AddTopics(sid, map[string]int{"creative": 100})
	}
	want(7, map[string]int{"learning": 15, "nature": 100, "creative": MaxTopicPerDay})
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	if s, _ = Open(path, func() time.Time { return now }); s.TopicTotals(sid, 1)["learning"] != 15 {
		t.Fatal("the totals are not in the file")
	}
	// The report covers seven days, the file thirty.
	now = now.AddDate(0, 0, 6)
	want(7, map[string]int{"learning": 15, "nature": 100, "creative": MaxTopicPerDay})
	now = now.AddDate(0, 0, 1)
	want(7, map[string]int{})
	now = now.AddDate(0, 0, KeepDays)
	s.Prune(nil)
	want(60, map[string]int{})
}

// Words that an earlier version stored stay until they are thirty days old or the parent deletes them.
func TestOldSearchWords(t *testing.T) {
	now := time.Date(2026, 11, 4, 15, 0, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), "usage.json")
	const file = `{"accounts":{"` + sid + `":{"2026-11-03":{"browseSec":60,"searches":{"volcano facts":2,"am i ill":1}},` +
		`"2026-11-04":{"videoSec":30,"searches":{"origami":1}},"2026-11-02":{"browseSec":5}},"other":{"2026-11-04":{"searches":{"cats":1}}}}}`
	if err := os.WriteFile(path, []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if s.OldSearchDays(sid) != 2 || s.OldSearchDays("nobody") != 0 {
		t.Fatalf("days with words: %d", s.OldSearchDays(sid))
	}
	old := s.OldSearches(sid)
	if len(old) != 2 || old[0].Day != "2026-11-04" || old[1].Day != "2026-11-03" || len(old[1].Searches) != 2 || old[1].Searches[0] != (Count{"volcano facts", 2}) {
		t.Fatalf("newest day first, most used first: %+v", old)
	}
	// A report adds time and leaves the old words as they are.
	s.AddUsage(sid, Usage{Browser: "chrome", BrowseSec: 10})
	s.AddTopics(sid, map[string]int{"learning": 5})
	if got := s.OldSearches(sid); fmt.Sprint(got) != fmt.Sprint(old) {
		t.Fatalf("changed: %+v", got)
	}
	if err := s.ForgetSearches(sid); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	for _, gone := range []string{"volcano", "ill", "origami"} {
		if strings.Contains(string(data), gone) {
			t.Errorf("%q is still in the file", gone)
		}
	}
	if !strings.Contains(string(data), "cats") || s.OldSearchDays("other") != 1 {
		t.Error("the other child's records must stay")
	}
	if d := s.Today(sid); d.VideoSec != 30 || d.BrowseSec != 10 || s.TopicTotals(sid, 1)["learning"] != 5 {
		t.Errorf("the rest of the day must stay: %d s video, %d s browsing, %v", d.VideoSec, d.BrowseSec, s.TopicTotals(sid, 1))
	}
	if s.OldSearchDays(sid) != 0 || len(s.OldSearches(sid)) != 0 {
		t.Error("still listed")
	}
	now = now.AddDate(0, 0, KeepDays+1)
	s.Prune(nil)
	if s.OldSearchDays("other") != 0 {
		t.Error("the words outlive the thirty days")
	}
}

// When the disk refuses, the caller hears about it, and the next save tries again.
func TestForgettingWordsReportsAFailedSave(t *testing.T) {
	now := time.Date(2026, 11, 4, 15, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	path := filepath.Join(dir, "usage.json")
	if err := os.WriteFile(path, []byte(`{"accounts":{"`+sid+`":{"2026-11-04":{"searches":{"origami":1}}}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s, _ := Open(path, func() time.Time { return now })
	s.Path = filepath.Join(dir, "missing", "usage.json")
	if err := s.ForgetSearches(sid); err == nil {
		t.Fatal("no error although nothing was written")
	}
	s.Path = path
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); strings.Contains(string(data), "origami") {
		t.Fatal("the words are still in the file after the next save")
	}
	// Nothing left to delete is no error.
	if err := s.ForgetSearches(sid); err != nil {
		t.Fatal(err)
	}
}

func TestRecentContacts(t *testing.T) {
	now := time.Date(2026, 11, 4, 15, 0, 0, 0, time.UTC)
	s, _ := Open("", func() time.Time { return now })
	s.AddUsage(sid, Usage{Browser: "firefox", ExtensionVersion: "0.7.3"})
	now = now.Add(4 * time.Minute)
	s.AddUsage(sid, Usage{Browser: "chrome", ExtensionVersion: "0.9.0", Words: true})
	s.AddUsage("other", Usage{Browser: "chrome", ExtensionVersion: "0.9.0"})
	if got := s.RecentContacts(sid, now.Add(-5*time.Minute)); len(got) != 2 {
		t.Fatalf("both browsers of this child: %+v", got)
	}
	now = now.Add(2 * time.Minute)
	s.AddUsage(sid, Usage{Browser: "chrome", ExtensionVersion: "0.9.0"})
	if got := s.RecentContacts(sid, now.Add(-5*time.Minute)); len(got) != 1 || !got[0].Words {
		t.Fatalf("the same version sent words before: %+v", got)
	}
	s.AddUsage(sid, Usage{Browser: "chrome", ExtensionVersion: "0.9.1"})
	if got := s.RecentContacts(sid, now.Add(-5*time.Minute)); len(got) != 1 || got[0].Words {
		t.Fatalf("a new version starts afresh: %+v", got)
	}
}
