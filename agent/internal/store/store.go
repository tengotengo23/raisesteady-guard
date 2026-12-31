// Package store keeps each protected account's daily usage, grants and
// blocked-page counts for 30 days. No full URLs are stored.
package store

import (
	"errors"
	"os"
	"sort"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// KeepDays is how long daily records are kept.
const KeepDays = 30

// MaxPerCall is the most seconds one usage report may add to each field.
const MaxPerCall = 120

// FirstReportCap is the most seconds a browser's first report may add.
const FirstReportCap = 60

const (
	maxDomainsPerDay  = 200
	maxDomainsPerCall = 50
	maxBlockedDomains = 100
	maxExtraMinPerDay = 240
	maxEventsPerDay   = 5000
	// MaxGamePerCall caps one game-time step (the guard runs every 3 seconds).
	MaxGamePerCall = 10
	// MaxRequests is how many open requests an account keeps; RequestDays how long.
	MaxRequests = 20
	RequestDays = 7
	// MaxNoteLen is the longest note on a request, in characters.
	MaxNoteLen = 140
)

// Day is one account's record for one local date.
type Day struct {
	FinishStep     int                  `json:"finishStep,omitempty"`
	FinishUntil    int64                `json:"finishUntil,omitempty"`
	FinishByChild  bool                 `json:"finishByChild,omitempty"`
	Tutor          map[string]*Practice `json:"tutor,omitempty"`
	Study          map[string]int       `json:"study,omitempty"`
	StudyUsed      int                  `json:"studyUsed,omitempty"`
	BrowseSec      int                  `json:"browseSec"`
	VideoSec       int                  `json:"videoSec"`
	LearningSec    int                  `json:"learningSec"`
	ExtraMin       int                  `json:"extraMin"`
	Domains        map[string]int       `json:"domains,omitempty"`
	Blocked        map[string]int       `json:"blocked,omitempty"`        // reason -> count
	BlockedDomains map[string]int       `json:"blockedDomains,omitempty"` // domain -> count
	// 0.3.0 (P2-160)
	Searches     map[string]int `json:"searches,omitempty"`     // what was typed, from versions before 0.9.0 (topics.go)
	SearchTopics map[string]int `json:"searchTopics,omitempty"` // subject -> searches, in groups of five
	GameSec      int            `json:"gameSec,omitempty"`      // PC game time
	GameWarned   bool           `json:"gameWarned,omitempty"`   // the 5-minute warning was shown
	AppsClosed   map[string]int `json:"appsClosed,omitempty"`   // app id -> times closed
}

type file struct {
	Accounts map[string]map[string]*Day `json:"accounts"` // SID -> "2026-11-03" -> day
	// Requests are the child's open requests per account (P2-160).
	Requests map[string][]Request `json:"requests,omitempty"`
	// Refusals are today's "No" and "End now" answers per account, as salted hashes (P2-418).
	Refusals map[string][]Refusal `json:"refusals,omitempty"`
	Salt     string               `json:"salt,omitempty"`
}

// Store is safe for concurrent use.
type Store struct {
	mu    sync.Mutex
	Path  string
	Now   func() time.Time
	data  file
	last  map[string]Contact // SID|browser -> last report, never written to disk
	dirty bool
}

// Open loads the store from path (missing file: empty store).
func Open(path string, now func() time.Time) (*Store, error) {
	s := &Store{Path: path, Now: now, last: map[string]Contact{}}
	if s.Now == nil {
		s.Now = time.Now
	}
	s.data.Accounts = map[string]map[string]*Day{}
	if path != "" {
		if err := core.LoadJSON(path, &s.data); err != nil && !errors.Is(err, os.ErrNotExist) {
			// A damaged file starts a fresh store rather than stopping the agent.
			s.data.Accounts = map[string]map[string]*Day{}
		}
		if s.data.Accounts == nil {
			s.data.Accounts = map[string]map[string]*Day{}
		}
	}
	// A machine can be shut down every night before a continuous 24-hour timer fires.
	s.pruneTutor()
	s.dropPageRequests()
	return s, nil
}

// DayKey is the local date of t.
func DayKey(t time.Time) string { return t.Format("2006-01-02") }

func (s *Store) day(sid string, t time.Time) *Day {
	days := s.data.Accounts[sid]
	if days == nil {
		days = map[string]*Day{}
		s.data.Accounts[sid] = days
	}
	k := DayKey(t)
	d := days[k]
	if d == nil {
		d = &Day{}
		days[k] = d
	}
	return d
}

// Today returns a copy of today's record.
func (s *Store) Today(sid string) Day {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.day(sid, s.Now())
	return Day{FinishStep: d.FinishStep, FinishUntil: d.FinishUntil, FinishByChild: d.FinishByChild, BrowseSec: d.BrowseSec, VideoSec: d.VideoSec, LearningSec: d.LearningSec, ExtraMin: d.ExtraMin}
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// Usage is one report from a browser.
type Usage struct {
	ExtensionVersion string

	Browser     string
	BrowseSec   int
	VideoSec    int
	LearningSec int
	Domains     map[string]int
	// Words says that this extension still sends what was typed. The words themselves stop at the door.
	Words bool
}

// AddUsage adds a report, capping each field to the real seconds since this
// browser's last report and to MaxPerCall.
func (s *Store) AddUsage(sid string, u Usage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	key := sid + "|" + u.Browser
	limit := FirstReportCap
	if t, ok := s.last[key]; ok {
		el := int(now.Sub(t.At).Seconds() + 0.999)
		limit = clamp(el, 0, MaxPerCall)
	}
	last := s.last[key]
	s.last[key] = Contact{At: now, ExtensionVersion: u.ExtensionVersion,
		Words: u.Words || last.Words && last.ExtensionVersion == u.ExtensionVersion}
	if len(s.last) > 1000 {
		s.last = map[string]Contact{key: s.last[key]}
	}
	d := s.day(sid, now)
	b := clamp(u.BrowseSec, 0, limit)
	v := clamp(u.VideoSec, 0, limit)
	l := clamp(u.LearningSec, 0, limit)
	d.BrowseSec += b
	d.VideoSec += v
	d.LearningSec += l
	if d.Domains == nil {
		d.Domains = map[string]int{}
	}
	n := 0
	for dom, sec := range u.Domains {
		if n >= maxDomainsPerCall {
			break
		}
		dom = core.NormalizeDomain(dom)
		if dom == "" {
			continue
		}
		n++
		if _, ok := d.Domains[dom]; !ok && len(d.Domains) >= maxDomainsPerDay {
			continue
		}
		d.Domains[dom] += clamp(sec, 0, limit)
	}
	s.dirty = true
}

// Contact records an extension's most recent message, not a behavioural test.
type Contact struct {
	At               time.Time
	ExtensionVersion string // empty for a legacy extension
	Words            bool   // this version has sent what was typed (since the service started)
}

// LastContact returns a consistent timestamp and version for the account and
// browser since the service started. A legacy message clears the prior version.
func (s *Store) LastContact(sid, browser string) (Contact, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.last[sid+"|"+browser]
	return t, ok
}

// LastSeen returns when a browser's extension last reported usage.
func (s *Store) LastSeen(sid, browser string) (time.Time, bool) {
	c, ok := s.LastContact(sid, browser)
	return c.At, ok
}

// AddExtra grants extra minutes for today and returns today's total extra.
func (s *Store) AddExtra(sid string, minutes int) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.day(sid, s.Now())
	d.ExtraMin = clamp(d.ExtraMin+minutes, 0, maxExtraMinPerDay)
	if minutes > 0 {
		d.GameWarned = false // more time: the game-time warning may show again
	}
	s.dirty = true
	return d.ExtraMin
}

// AddEvent counts a blocked page by reason and domain.
func (s *Store) AddEvent(sid, reason, domain string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.day(sid, s.Now())
	if d.Blocked == nil {
		d.Blocked = map[string]int{}
	}
	total := 0
	for _, c := range d.Blocked {
		total += c
	}
	if total >= maxEventsPerDay {
		return
	}
	d.Blocked[reason]++
	if domain != "" {
		if d.BlockedDomains == nil {
			d.BlockedDomains = map[string]int{}
		}
		if _, ok := d.BlockedDomains[domain]; ok || len(d.BlockedDomains) < maxBlockedDomains {
			d.BlockedDomains[domain]++
		}
	}
	s.dirty = true
}

// DayReport is one line of the parent's report.
type DayReport struct {
	Day         string
	BrowseMin   int
	VideoMin    int
	LearningMin int
	GameMin     int
	Blocked     int
	ByReason    map[string]int
}

// Report returns the last n days (oldest first) and the top domains by time.
func (s *Store) Report(sid string, n int) ([]DayReport, []DomainTime) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	var out []DayReport
	tot := map[string]int{}
	for i := n - 1; i >= 0; i-- {
		t := now.AddDate(0, 0, -i)
		k := DayKey(t)
		r := DayReport{Day: k, ByReason: map[string]int{}}
		if d := s.data.Accounts[sid][k]; d != nil {
			r.BrowseMin = d.BrowseSec / 60
			r.VideoMin = d.VideoSec / 60
			r.LearningMin = d.LearningSec / 60
			r.GameMin = d.GameSec / 60
			for reason, c := range d.Blocked {
				r.Blocked += c
				r.ByReason[reason] = c
			}
			for dom, sec := range d.Domains {
				tot[dom] += sec
			}
		}
		out = append(out, r)
	}
	var doms []DomainTime
	for d, sec := range tot {
		doms = append(doms, DomainTime{Domain: d, Min: sec / 60})
	}
	sort.Slice(doms, func(i, j int) bool {
		if doms[i].Min != doms[j].Min {
			return doms[i].Min > doms[j].Min
		}
		return doms[i].Domain < doms[j].Domain
	})
	if len(doms) > 10 {
		doms = doms[:10]
	}
	return out, doms
}

// DomainTime is minutes spent on one domain.
type DomainTime struct {
	Domain string
	Min    int
}

// Prune drops days older than KeepDays, requests older than RequestDays and
// accounts not in keep.
func (s *Store) Prune(keep map[string]bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cut := DayKey(s.Now().AddDate(0, 0, -KeepDays))
	s.pruneRequests()
	s.pruneTutor()
	for sid := range s.data.Requests {
		if keep != nil && !keep[sid] {
			delete(s.data.Requests, sid)
			s.dirty = true
		}
	}
	s.pruneRefusals()
	for sid := range s.data.Refusals {
		if keep != nil && !keep[sid] {
			delete(s.data.Refusals, sid)
			s.dirty = true
		}
	}
	for sid, days := range s.data.Accounts {
		if keep != nil && !keep[sid] {
			delete(s.data.Accounts, sid)
			s.dirty = true
			continue
		}
		for k := range days {
			if k < cut {
				delete(days, k)
				s.dirty = true
			}
		}
	}
}

// DayCount returns how many days are stored for an account (for tests).
func (s *Store) DayCount(sid string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.data.Accounts[sid])
}

// Save writes the store if it changed.
func (s *Store) Save() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveLocked()
}

// saveLocked writes the file. A request for one page lives in memory only (P2-418): without its address,
// which is never written, it could not be answered after a restart, so it is not written either.
func (s *Store) saveLocked() error {
	if !s.dirty || s.Path == "" {
		return nil
	}
	d := s.data
	d.Requests = nil
	for sid, l := range s.data.Requests {
		for _, r := range l {
			if r.PageOnce {
				continue
			}
			if d.Requests == nil {
				d.Requests = map[string][]Request{}
			}
			d.Requests[sid] = append(d.Requests[sid], r)
		}
	}
	if err := core.SaveJSON(s.Path, &d); err != nil {
		return err
	}
	s.dirty = false
	return nil
}
