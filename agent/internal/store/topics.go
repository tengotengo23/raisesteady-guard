package store

import (
	"slices"
	"sort"
	"strings"
	"time"
)

// The report counts searches about a few broad subjects, in groups of five. The words themselves are never
// stored: Day.Searches only holds what versions before 0.9.0 wrote, until it is 30 days old or deleted.

// SearchTopics are the subjects, in the order of the report.
var SearchTopics = []string{"learning", "nature", "creative"}

const (
	// TopicStep is the size of a group: smaller numbers never reach the store.
	TopicStep = 5
	// MaxTopicPerCall is the most one report may add to a subject, MaxTopicPerDay the most a day keeps.
	MaxTopicPerCall = 100
	MaxTopicPerDay  = 500
)

// AddTopics adds whole groups to today's subjects and leaves out everything else.
func (s *Store) AddTopics(sid string, counts map[string]int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for topic, n := range counts {
		if !slices.Contains(SearchTopics, topic) || n < TopicStep || n > MaxTopicPerCall || n%TopicStep != 0 {
			continue
		}
		d := s.day(sid, s.Now())
		if d.SearchTopics == nil {
			d.SearchTopics = map[string]int{}
		}
		d.SearchTopics[topic] = min(d.SearchTopics[topic]+n, MaxTopicPerDay)
		s.dirty = true
	}
}

// TopicTotals adds up an account's subjects over the last days, today included.
func (s *Store) TopicTotals(sid string, days int) map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]int{}
	from, today := DayKey(s.Now().AddDate(0, 0, 1-days)), DayKey(s.Now())
	for key, d := range s.data.Accounts[sid] {
		if key < from || key > today {
			continue
		}
		for _, topic := range SearchTopics {
			if n := d.SearchTopics[topic]; n > 0 {
				out[topic] += n
			}
		}
	}
	return out
}

// OldSearchDays is the number of days with words from an earlier version.
func (s *Store) OldSearchDays(sid string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, d := range s.data.Accounts[sid] {
		if len(d.Searches) > 0 {
			n++
		}
	}
	return n
}

// OldSearches lists the words from an earlier version, newest day first.
func (s *Store) OldSearches(sid string) []DayDetail {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []DayDetail
	for key, d := range s.data.Accounts[sid] {
		if len(d.Searches) > 0 {
			out = append(out, DayDetail{Day: key, Searches: sorted(d.Searches, 0)})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Day > out[j].Day })
	return out
}

// ForgetSearches deletes an account's words from an earlier version and writes the file at once. After an
// error the words are gone from memory, and the next save removes them from the file.
func (s *Store) ForgetSearches(sid string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.data.Accounts[sid] {
		if d.Searches != nil {
			d.Searches = nil
			s.dirty = true
		}
	}
	return s.saveLocked()
}

// RecentContacts lists the browsers of an account that were in touch since then.
func (s *Store) RecentContacts(sid string, since time.Time) []Contact {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Contact
	for key, c := range s.last {
		if strings.HasPrefix(key, sid+"|") && !c.At.Before(since) {
			out = append(out, c)
		}
	}
	return out
}
