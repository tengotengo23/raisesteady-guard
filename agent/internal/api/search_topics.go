package api

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// The report about searches (0.9.0). The extension sorts a search into one of a few subjects itself and
// reports whole groups of five: no words, times or addresses. Older extensions sent the words; these are
// dropped at the door, and the answer tells the extension that reporting is off, so it deletes what it holds.

// searchSummary is one report: how many searches, in groups of five, fell to each subject.
type searchSummary struct {
	Scope, ID string
	Counts    map[string]int
}

const (
	// summaryFrom is the first extension that reports subjects instead of words.
	summaryFrom = "0.9.0"
	// contactTime is how long a browser counts as in use after its last report. It reports every 30 seconds.
	contactTime = 5 * time.Minute
	// maxCounted is how many reports are remembered under one key; then the key changes.
	maxCounted = 1000
)

var (
	summaryIDRe = regexp.MustCompile(`^"[0-9a-f]{32}"$`)
	groupsRe    = regexp.MustCompile(`^(5|[1-9][05]|100)$`) // whole groups of five, up to 100
)

// readSummary takes the search summary out of a usage report. It reads name by name, because the ordinary
// decoder forgives what must not pass here: unknown and repeated names, other spellings, 5.0 for 5. Whatever
// is wrong, there is no summary. words says that the report has the field in which older extensions send words.
func readSummary(body []byte) (sum *searchSummary, words bool) {
	var raw json.RawMessage
	found, exact := 0, false
	if !eachField(body, func(name string, val json.RawMessage) bool {
		switch {
		case strings.EqualFold(name, "searches"):
			words = true
		case strings.EqualFold(name, "searchSummary"):
			found++
			raw, exact = val, name == "searchSummary"
		}
		return true
	}) || found != 1 || !exact {
		return nil, words
	}
	sum = &searchSummary{Counts: map[string]int{}}
	seen := map[string]bool{}
	if !eachField(raw, func(name string, val json.RawMessage) bool {
		if seen[name] {
			return false
		}
		seen[name] = true
		switch name {
		case "scope":
			return readID(val, &sum.Scope)
		case "id":
			return readID(val, &sum.ID)
		case "counts":
			return eachField(val, func(topic string, n json.RawMessage) bool {
				if _, twice := sum.Counts[topic]; twice || !slices.Contains(store.SearchTopics, topic) || !groupsRe.Match(n) {
					return false
				}
				sum.Counts[topic], _ = strconv.Atoi(string(n))
				return true
			})
		}
		return false
	}) || len(seen) != 3 || len(sum.Counts) == 0 {
		return nil, words
	}
	return sum, words
}

func readID(val json.RawMessage, id *string) bool {
	if !summaryIDRe.Match(val) {
		return false
	}
	*id = string(val[1 : len(val)-1])
	return true
}

// eachField calls fn for every name of a JSON object, repeated ones too, until fn returns false. It returns
// false when fn did, or when data is not an object.
func eachField(data []byte, fn func(name string, val json.RawMessage) bool) bool {
	dec := json.NewDecoder(bytes.NewReader(data))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return false
	}
	for dec.More() {
		t, err := dec.Token()
		name, ok := t.(string)
		var val json.RawMessage
		if err != nil || !ok || dec.Decode(&val) != nil || !fn(name, val) {
			return false
		}
	}
	_, err := dec.Token()
	return err == nil
}

// summaryDesk hands out the key under which a browser may report, and remembers which reports were counted.
// It lives in memory only: after a restart every browser gets a new key, so a report that was counted just
// before is refused instead of counted twice.
type summaryDesk struct {
	mu   sync.Mutex
	keys map[string]*summaryKey // by account
}

type summaryKey struct {
	token, day string // what the key was made for
	key        string
	counted    map[string]bool
}

// entry returns the account's key and makes a new one when the day or the connection code has changed.
// The caller holds d.mu.
func (d *summaryDesk) entry(sid, token, day string) *summaryKey {
	k := d.keys[sid]
	if k == nil || k.token != token || k.day != day || len(k.counted) >= maxCounted {
		var b [16]byte
		_, _ = rand.Read(b[:]) // never fails
		k = &summaryKey{token: token, day: day, key: hex.EncodeToString(b[:]), counted: map[string]bool{}}
		if d.keys == nil {
			d.keys = map[string]*summaryKey{}
		}
		d.keys[sid] = k
	}
	return k
}

func (d *summaryDesk) key(sid, token, day string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.entry(sid, token, day).key
}

// take runs count once for a report under the current key. It returns false when the key is another one.
func (d *summaryDesk) take(sid, token, day string, sum *searchSummary, count func()) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	k := d.entry(sid, token, day)
	if sum.Scope != k.key {
		return false
	}
	if !k.counted[sum.ID] {
		count()
		k.counted[sum.ID] = true
	}
	return true
}

// changed ends the keys of the accounts whose reporting was switched or whose connection code is new, so
// that nothing gathered before the parent's decision comes in after it.
func (d *summaryDesk) changed(before, after core.Config) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, a := range before.Accounts {
		i := indexOfSID(&after, a.SID)
		if i < 0 || after.Accounts[i].Token != a.Token || after.Accounts[i].SearchesOff != a.SearchesOff {
			delete(d.keys, a.SID)
		}
	}
}

// countsTopics reports whether an extension counts subjects itself and has not sent words.
func countsTopics(c store.Contact) bool {
	n := newerThan(c.ExtensionVersion, summaryFrom)
	return !c.Words && (n == 0 || n == 1)
}

// currentBrowsers reports whether the account's browsers in use all count subjects themselves. It answers
// a request that does not say which extension asks.
func (s *Server) currentBrowsers(sid string) bool {
	in := s.Store.RecentContacts(sid, s.now().Add(-contactTime))
	return len(in) > 0 && !slices.ContainsFunc(in, func(c store.Contact) bool { return !countsTopics(c) })
}

// currentBrowser is the same for one browser that has just reported.
func (s *Server) currentBrowser(sid, browser string) bool {
	c, ok := s.Store.LastContact(sid, browser)
	return ok && countsTopics(c)
}

// searchKey is the key for reports about searches, or "" when nothing is counted: the parent switched it
// off, the setup is not finished, an adult uses the account, or the extension is an older one.
func (s *Server) searchKey(cfg core.Config, acct int, view *AccessView, now time.Time, current bool) string {
	a := cfg.Accounts[acct]
	if !current || a.SearchesOff || cfg.SetupPending || view != nil && view.Mode == "parent" {
		return ""
	}
	return s.summaries.key(a.SID, a.Token, store.DayKey(now))
}

// takeSummary counts a report once and returns its id, or "" when it does not count. It reads the settings
// again under the lock that guards the parent's changes: once reporting is off, nothing more comes in.
func (s *Server) takeSummary(token, browser string, sum *searchSummary) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg, now := s.Config(), s.now()
	acct, ok := cfg.AccountByToken(token)
	if !ok {
		return ""
	}
	a := cfg.Accounts[acct]
	if s.searchKey(cfg, acct, s.Access.View(cfg, a, now), now, s.currentBrowser(a.SID, browser)) == "" ||
		!s.summaries.take(a.SID, a.Token, store.DayKey(now), sum, func() { s.Store.AddTopics(a.SID, sum.Counts) }) {
		return ""
	}
	return sum.ID
}

// fillSubjects adds the subjects of the last seven days to the parent page, and what an earlier version left:
// the words themselves are read only when the parent opens the list.
func (s *Server) fillSubjects(d *pageData, acct core.Account, lang string, open bool) {
	totals := s.Store.TopicTotals(acct.SID, 7)
	for _, topic := range store.SearchTopics {
		if n := totals[topic]; n > 0 {
			d.Subjects = append(d.Subjects, countView{Name: T(lang, "subject_"+topic), Count: n})
		}
	}
	state := "subjects_wait"
	switch {
	case acct.SearchesOff:
		state = "subjects_off"
	case d.Access != nil && d.Access.Mode == "parent":
		state = "subjects_paused"
	case slices.ContainsFunc(s.Store.RecentContacts(acct.SID, time.Time{}), countsTopics):
		state = "subjects_on"
	}
	d.SubjectsState = T(lang, state)
	if d.HasWords = s.Store.OldSearchDays(acct.SID) > 0; d.HasWords && open {
		d.WordsOpen, d.WordDays = true, s.Store.OldSearches(acct.SID)
	}
}

// handleWords deletes the search words that an earlier version kept for one child, and nothing else.
func (s *Server) handleWords(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	kind, answer := "ok", "words_deleted"
	if r.PostForm.Get("action") != "delete" {
		kind, answer = "err", "bad_input"
	} else if s.Store.ForgetSearches(cfg.Accounts[i].SID) != nil {
		kind, answer = "err", "words_kept"
	}
	s.redirect(w, r, lang, kind, answer, "a", strconv.Itoa(i), "sec", "words")
}
