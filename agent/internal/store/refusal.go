package store

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"

	"raisesteady-guard/agent/internal/core"
)

// Refusals (P2-418): a parent's "No" or "End now" holds for the rest of the local day, also from a second
// browser and after the agent restarts, so the block page's "You can ask again tomorrow" is true. The file
// keeps only a salted hash of the item (never the site, page or video), the answer and the day; at most
// MaxRefusals per profile, nothing from an earlier day. A request that simply ran out is no refusal.

// MaxRefusals is how many refused items one profile keeps for the day; the 21st forgets the oldest.
const MaxRefusals = 20

// Refusal is one refused item, as written to the store file.
type Refusal struct {
	Key   string `json:"k"`
	State string `json:"s"` // "declined" or "revoked"
	Day   string `json:"d"`
}

// refusalKey hashes an item with this install's salt; it must run under mu.
func (s *Store) refusalKey(item []string) string {
	if s.data.Salt == "" {
		s.data.Salt = core.RandomHex(16)
		s.dirty = true
	}
	h := sha256.Sum256([]byte(s.data.Salt + "\x00" + strings.Join(item, "\x00")))
	return hex.EncodeToString(h[:16])
}

// pruneRefusals drops answers from earlier days; it must run under mu.
func (s *Store) pruneRefusals() {
	today := DayKey(s.Now())
	for sid, l := range s.data.Refusals {
		keep := l[:0:0]
		for _, x := range l {
			if x.Day == today {
				keep = append(keep, x)
			}
		}
		if len(keep) != len(l) {
			s.dirty = true
		}
		if len(keep) == 0 {
			delete(s.data.Refusals, sid)
		} else {
			s.data.Refusals[sid] = keep
		}
	}
}

// Refuse records that the parent said no to an item, or ended it, for the rest of today. The item is a
// list such as ("site", domain), ("page", domain, path), ("video", id) or ("time").
func (s *Store) Refuse(sid, state string, item ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.Refusals == nil {
		s.data.Refusals = map[string][]Refusal{}
	}
	s.pruneRefusals()
	key := s.refusalKey(item)
	l := s.data.Refusals[sid]
	keep := make([]Refusal, 0, len(l)+1)
	for _, x := range l {
		if x.Key != key {
			keep = append(keep, x)
		}
	}
	keep = append(keep, Refusal{Key: key, State: state, Day: DayKey(s.Now())})
	if len(keep) > MaxRefusals {
		keep = keep[len(keep)-MaxRefusals:]
	}
	s.data.Refusals[sid] = keep
	s.dirty = true
}

// Refused returns "declined" or "revoked" when the parent refused the item today, else "".
func (s *Store) Refused(sid string, item ...string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneRefusals()
	if len(s.data.Refusals[sid]) == 0 {
		return ""
	}
	key := s.refusalKey(item)
	for _, x := range s.data.Refusals[sid] {
		if x.Key == key {
			return x.State
		}
	}
	return ""
}
