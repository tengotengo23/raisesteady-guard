package api

import (
	"fmt"
	"raisesteady-guard/agent/internal/core"
	"regexp"
	"sync"
	"time"
)

type pauseReceipt struct {
	at  time.Time
	rev int
}
type profileDesk struct {
	mu       sync.Mutex
	rows     map[string]map[string]pauseReceipt
	overflow map[string]time.Time
}

var profileID = regexp.MustCompile("^[a-f0-9]{32}$")

// A handle lasts for a browser session. Keep neither identifiers nor
// acknowledgements across service restarts. A legacy client can only wait.
func (d *profileDesk) note(a core.Account, browser, id string, rev int, now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !profileID.MatchString(id) {
		id = "unknown"
		rev = 0
	}
	if rev != a.PauseRevision && rev != -a.PauseRevision {
		rev = 0
	}
	if d.rows == nil {
		d.rows = map[string]map[string]pauseReceipt{}
		d.overflow = map[string]time.Time{}
	}
	if d.rows[a.Token] == nil {
		d.rows[a.Token] = map[string]pauseReceipt{}
	}
	m := d.rows[a.Token]
	for key, r := range m {
		if now.Sub(r.at) > contactTime {
			delete(m, key)
		}
	}
	key := browser + "/" + id
	if _, exists := m[key]; !exists && len(m) >= 64 {
		d.overflow[a.Token] = now
		return
	}
	m[key] = pauseReceipt{now, rev}
}
func (s *Server) pauseText(a core.Account, lang string) string {
	now := s.now()
	if active, _ := a.PausedAt(now); !active && a.PauseUntil != "" {
		return T(lang, "pauseExpired")
	}
	if a.PauseRevision <= 0 {
		if a.PauseUntil != "" {
			return T(lang, "pauseWait")
		}
		return ""
	}
	d := &s.profiles
	d.mu.Lock()
	defer d.mu.Unlock()
	confirmed := 0
	waiting := now.Sub(d.overflow[a.Token]) <= contactTime
	for _, r := range d.rows[a.Token] {
		if r.at.After(now) || now.Sub(r.at) > contactTime {
			continue
		}
		if r.rev == -a.PauseRevision {
			return T(lang, "pauseFailed")
		}
		if r.rev != a.PauseRevision {
			waiting = true
		} else {
			confirmed++
		}
	}
	if waiting || confirmed == 0 {
		return T(lang, "pauseWait")
	}
	return fmt.Sprintf(T(lang, "pauseConfirmed"), confirmed)
}
