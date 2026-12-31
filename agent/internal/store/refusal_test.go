package store

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// P2-418: a refusal holds for the local day, survives a restart, keeps no site, page or video in the file and
// forgets the oldest past MaxRefusals.
func TestRefusalsBoundedAndDaily(t *testing.T) {
	now := time.Date(2026, 11, 3, 15, 0, 0, 0, time.Local)
	path := filepath.Join(t.TempDir(), "store.json")
	s, err := Open(path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	const kid, other = "S-1", "S-2"
	for i := 0; i <= MaxRefusals; i++ { // 21 items: the first is forgotten
		s.Refuse(kid, "declined", "site", "site"+strconv.Itoa(i)+".example")
	}
	if got := s.Refused(kid, "site", "site0.example"); got != "" {
		t.Fatalf("the oldest of %d should be forgotten: %q", MaxRefusals+1, got)
	}
	if got := s.Refused(kid, "site", "site1.example"); got != "declined" {
		t.Fatalf("the second oldest should still hold: %q", got)
	}
	s.Refuse(kid, "revoked", "page", "games.example", "/science/levers")
	s.Refuse(kid, "revoked", "page", "games.example", "/science/levers") // the same item is kept once
	if got := s.Refused(kid, "page", "games.example", "/science/levers"); got != "revoked" {
		t.Fatalf("page: %q", got)
	}
	if n := len(s.data.Refusals[kid]); n != MaxRefusals {
		t.Fatalf("kept %d, want %d", n, MaxRefusals)
	}
	if s.Refused(kid, "site", "games.example") != "" || s.Refused(other, "page", "games.example", "/science/levers") != "" {
		t.Fatal("a refused page must not refuse its site, nor another profile")
	}
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"games.example", "/science/levers", "site5.example"} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("the file names %q", leak)
		}
	}

	// A restart keeps the day's refusals (and the salt that names them).
	s2, err := Open(path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if got := s2.Refused(kid, "page", "games.example", "/science/levers"); got != "revoked" {
		t.Fatalf("after a restart: %q", got)
	}

	// The next local day forgets them, in memory and in the file.
	now = time.Date(2026, 11, 4, 0, 0, 1, 0, time.Local)
	if got := s2.Refused(kid, "page", "games.example", "/science/levers"); got != "" {
		t.Fatalf("the next day: %q", got)
	}
	if err := s2.Save(); err != nil {
		t.Fatal(err)
	}
	if raw, _ = os.ReadFile(path); strings.Contains(string(raw), `"refusals"`) {
		t.Fatalf("yesterday's refusals stay in the file: %s", raw)
	}
}
