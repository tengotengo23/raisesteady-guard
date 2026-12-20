package api

import (
	"sync"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// Keep only distinct public watch IDs observed playing today. No URLs, titles,
// history file, or additional network requests for metadata.
type playbackLog struct {
	mu        sync.Mutex
	day       string
	byAccount map[string][]string
}

func (s *Server) playbackToday(a core.Account, id string) []string {
	p := &s.playback
	p.mu.Lock()
	defer p.mu.Unlock()
	// Check consent again under the same lock as erasure. A stale usage
	// request cannot repopulate the list after an adult turns it off.
	cfg := s.Config()
	i := indexOfSID(&cfg, a.SID)
	day := store.DayKey(s.now())
	if p.day != day || p.byAccount == nil {
		p.day, p.byAccount = day, make(map[string][]string)
	}
	for sid := range p.byAccount {
		j := indexOfSID(&cfg, sid)
		if j < 0 || !cfg.Accounts[j].ShowPlayback {
			delete(p.byAccount, sid)
		}
	}
	if i < 0 || !a.ShowPlayback || !cfg.Accounts[i].ShowPlayback || a.Token != cfg.Accounts[i].Token || cfg.SetupPending {
		return nil
	}
	ids := p.byAccount[a.SID]
	if videoIDPattern.MatchString(id) {
		for i, v := range ids {
			if v == id {
				ids = append(ids[:i], ids[i+1:]...)
				break
			}
		}
		ids = append([]string{id}, ids...)
		if len(ids) > 20 {
			ids = ids[:20]
		}
		p.byAccount[a.SID] = ids
	}
	return append([]string(nil), ids...)
}
