package api

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

const (
	batch1 = "0123456789abcdef0123456789abcdef"
	batch2 = "fedcba9876543210fedcba9876543210"
	// What a child might type. It must not be found anywhere after a report.
	private = "my uncle scares me"
)

var keyRe = regexp.MustCompile(`^[0-9a-f]{32}$`)

// report sends a usage report of the current extension, with more fields if any.
func (r *rig) report(t *testing.T, token, more string) (State, int) {
	t.Helper()
	w := r.do(req{method: "POST", path: "/v1/usage", token: token, body: `{"browser":"chrome","extensionVersion":"0.9.0","browseSec":1` + more + `}`})
	if w.Code != http.StatusOK {
		return State{}, w.Code
	}
	return decodeState(t, w), w.Code
}

// batch is a search summary as the extension writes it.
func batch(scope, id, counts string) string {
	return fmt.Sprintf(`,"searchSummary":{"scope":%q,"id":%q,"counts":{%s}}`, scope, id, counts)
}

func (r *rig) topics(sid string) map[string]int { return r.s.Store.TopicTotals(sid, 7) }

func (r *rig) wantTopics(t *testing.T, sid string, want map[string]int) {
	t.Helper()
	if got := r.topics(sid); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("topics %v, want %v", got, want)
	}
}

func TestSearchSummaryIsCountedOnce(t *testing.T) {
	r := newRig(t)
	st, _ := r.report(t, tokA, "")
	key := st.SearchSummaryKey
	if !st.Searches || !keyRe.MatchString(key) || st.SearchSummaryAck != "" {
		t.Fatalf("no key for the current extension: %v %q %q", st.Searches, key, st.SearchSummaryAck)
	}
	if again, _ := r.report(t, tokA, ""); again.SearchSummaryKey != key {
		t.Fatal("the key changed without a reason")
	}
	if get := decodeState(t, r.do(req{path: "/v1/state", token: tokA})); !get.Searches || get.SearchSummaryKey != key {
		t.Fatalf("GET shows another key: %v %q", get.Searches, get.SearchSummaryKey)
	}
	one := batch(key, batch1, `"learning":5,"creative":10`)
	for i := 0; i < 3; i++ { // the answer was lost: the extension sends the same batch again
		if st, _ = r.report(t, tokA, one); st.SearchSummaryAck != batch1 {
			t.Fatalf("try %d: ack %q", i, st.SearchSummaryAck)
		}
	}
	r.wantTopics(t, kidA, map[string]int{"learning": 5, "creative": 10})
	if st, _ = r.report(t, tokA, batch(key, batch2, `"nature":100`)); st.SearchSummaryAck != batch2 {
		t.Fatal("the second batch was refused")
	}
	r.wantTopics(t, kidA, map[string]int{"learning": 5, "creative": 10, "nature": 100})
	r.wantTopics(t, kidB, map[string]int{})
	if st, _ = r.report(t, tokA, ""); st.SearchSummaryAck != "" {
		t.Fatal("an acknowledgement without a batch")
	}
}

func TestSearchSummaryWithWhitespace(t *testing.T) {
	r := newRig(t)
	st, _ := r.report(t, tokA, "")
	st, _ = r.report(t, tokA, ` , "searchSummary" : { "counts" : { "learning" : 5 , "nature" : 15 } , "id" : "`+batch1+`" , "scope" : "`+st.SearchSummaryKey+`" } `)
	if st.SearchSummaryAck != batch1 {
		t.Fatal("a valid summary with spaces was refused")
	}
	r.wantTopics(t, kidA, map[string]int{"learning": 5, "nature": 15})
}

func TestSearchSummaryIsReadStrictly(t *testing.T) {
	r := newRig(t)
	st, _ := r.report(t, tokA, "")
	key := st.SearchSummaryKey
	sum := func(inner string) string { return `,"searchSummary":` + inner }
	id := `"id":"` + batch1 + `"`
	scope := `"scope":"` + key + `"`
	counts := `"counts":{"learning":5}`
	for name, more := range map[string]string{
		"old key":                  batch(strings.Repeat("a", 32), batch1, `"learning":5`),
		"no scope":                 sum(`{` + id + `,` + counts + `}`),
		"no id":                    sum(`{` + scope + `,` + counts + `}`),
		"no counts":                sum(`{` + scope + `,` + id + `}`),
		"empty counts":             batch(key, batch1, ``),
		"id in capitals":           batch(key, strings.ToUpper(batch1), `"learning":5`),
		"id with hyphens":          batch(key, "01234567-89ab-cdef-0123-456789abcdef", `"learning":5`),
		"short id":                 batch(key, batch1[:31], `"learning":5`),
		"words as the id":          batch(key, private, `"learning":5`),
		"unknown subject":          batch(key, batch1, `"health":5`),
		"known and unknown":        batch(key, batch1, `"learning":5,"health":5`),
		"subject in capitals":      batch(key, batch1, `"Learning":5`),
		"words as a subject":       batch(key, batch1, `"`+private+`":5`),
		"exact number":             batch(key, batch1, `"learning":3`),
		"zero":                     batch(key, batch1, `"learning":0`),
		"negative":                 batch(key, batch1, `"learning":-5`),
		"too many":                 batch(key, batch1, `"learning":105`),
		"huge":                     batch(key, batch1, `"learning":99999999999999999999999995`),
		"fraction":                 batch(key, batch1, `"learning":5.0`),
		"exponent":                 batch(key, batch1, `"learning":1e1`),
		"number as text":           batch(key, batch1, `"learning":"5"`),
		"list":                     batch(key, batch1, `"learning":[5]`),
		"nothing":                  batch(key, batch1, `"learning":null`),
		"the same subject twice":   batch(key, batch1, `"learning":5,"learning":10`),
		"an extra field":           sum(`{` + scope + `,` + id + `,` + counts + `,"at":"16:05"}`),
		"the words beside it":      sum(`{` + scope + `,` + id + `,` + counts + `,"searches":{"` + private + `":1}}`),
		"scope twice":              sum(`{` + scope + `,` + scope + `,` + id + `,` + counts + `}`),
		"id twice":                 sum(`{` + scope + `,` + id + `,` + id + `,` + counts + `}`),
		"counts twice":             sum(`{` + scope + `,` + id + `,` + counts + `,` + counts + `}`),
		"two summaries":            batch(key, batch1, `"learning":5`) + batch(key, batch2, `"learning":5`),
		"a second spelling":        batch(key, batch1, `"learning":5`) + `,"SearchSummary":{}`,
		"another spelling":         `,"SEARCHSUMMARY":{` + scope + `,` + id + `,` + counts + `}`,
		"a list of summaries":      sum(`[{` + scope + `,` + id + `,` + counts + `}]`),
		"text":                     sum(`"` + private + `"`),
		"null":                     sum(`null`),
		"summary inside something": `,"data":{"searchSummary":{` + scope + `,` + id + `,` + counts + `}}`,
	} {
		st, code := r.report(t, tokA, more)
		if code != http.StatusOK || st.SearchSummaryAck != "" || len(r.topics(kidA)) != 0 {
			t.Errorf("%s: status %d, ack %q, counted %v", name, code, st.SearchSummaryAck, r.topics(kidA))
		}
		if st.SearchSummaryKey != key {
			t.Errorf("%s: a refused summary changed the key", name)
		}
	}
	if d := r.s.Store.Today(kidA); d.BrowseSec == 0 {
		t.Error("ordinary time must be counted even when a summary is refused")
	}
	if st, _ := r.report(t, tokA, batch(key, batch1, `"learning":5`)); st.SearchSummaryAck != batch1 {
		t.Error("the correct summary is refused after the wrong ones")
	}
}

// Words from an older extension are dropped in every shape, the time in the same report still counts, and the
// answer tells that extension to stop: it deletes the words it holds when searches is false.
func TestTypedWordsNeverEnter(t *testing.T) {
	quoted := `"` + private + `"`
	for name, more := range map[string]string{
		"old field":       `,"searches":{` + quoted + `:1}`,
		"nested":          `,"searches":{"a":{` + quoted + `:1}}`,
		"text":            `,"searches":` + quoted,
		"list":            `,"searches":[` + quoted + `]`,
		"wrong count":     `,"searches":{` + quoted + `:"n"}`,
		"other spelling":  `,"Searches":{` + quoted + `:1}`,
		"escaped name":    `,"\u0073earches":{` + quoted + `:1}`,
		"unknown field":   `,"query":` + quoted + `,"lastSearch":{"text":` + quoted + `}`,
		"beside a number": `,"searches":{` + quoted + `:1},"searchSummary":{"counts":{"learning":5}}`,
	} {
		for _, version := range []string{"", "0.5.0", "0.7.3", "0.8.9"} {
			r := newRig(t)
			r.s.Store.Path = filepath.Join(t.TempDir(), "usage.json")
			w := r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","extensionVersion":"` + version + `","browseSec":7` + more + `}`})
			st := decodeState(t, w)
			if st.Searches || st.SearchSummaryKey != "" || st.SearchSummaryAck != "" {
				t.Errorf("%s, version %q: the old extension is told to go on: %v %q", name, version, st.Searches, st.SearchSummaryKey)
			}
			if d := r.s.Store.Today(kidA); d.BrowseSec != 7 || r.s.Store.OldSearchDays(kidA) != 0 || len(r.topics(kidA)) != 0 {
				t.Errorf("%s, version %q: %d seconds, %d days with words, subjects %v", name, version, d.BrowseSec, r.s.Store.OldSearchDays(kidA), r.topics(kidA))
			}
			if err := r.s.Store.Save(); err != nil {
				t.Fatal(err)
			}
			file, err := os.ReadFile(r.s.Store.Path)
			if err != nil || strings.Contains(string(file), "uncle") || strings.Contains(string(file), "scares") {
				t.Errorf("%s, version %q: the words are in the file (%v)", name, version, err)
			}
			if strings.Contains(w.Body.String(), "uncle") {
				t.Errorf("%s, version %q: the words come back in the answer", name, version)
			}
		}
	}
}

// A test build of 0.9.0 has the version number of the current extension but still sends the words.
func TestAnExtensionThatSendsWordsIsToldToStop(t *testing.T) {
	r := newRig(t)
	if st, _ := r.report(t, tokA, ""); !st.Searches {
		t.Fatal("the current extension must report")
	}
	if st, _ := r.report(t, tokA, `,"searches":{"`+private+`":1}`); st.Searches || st.SearchSummaryKey != "" {
		t.Fatal("it sent words and is told to go on")
	}
	for i := 0; i < 3; i++ { // its later reports have no words, because it deleted them
		r.now = r.now.Add(time.Minute)
		if st, _ := r.report(t, tokA, ""); st.Searches {
			t.Fatal("it would start to collect again")
		}
		if st := decodeState(t, r.do(req{path: "/v1/state", token: tokA})); st.Searches || st.SearchSummaryKey != "" {
			t.Fatal("GET tells it to go on")
		}
	}
	w := r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","extensionVersion":"0.9.1"}`})
	if st := decodeState(t, w); !st.Searches || st.SearchSummaryKey == "" {
		t.Fatal("after its update it must be able to report")
	}
}

// GET carries no version, so it follows the browsers that were in touch lately: all of them must be current.
func TestStateFollowsTheBrowsersInTouch(t *testing.T) {
	r := newRig(t)
	get := func() bool {
		st := decodeState(t, r.do(req{path: "/v1/state", token: tokA}))
		if st.Searches != (st.SearchSummaryKey != "") {
			t.Fatalf("searches %v with key %q", st.Searches, st.SearchSummaryKey)
		}
		return st.Searches
	}
	usage := func(browser, version string) State {
		return decodeState(t, r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"` + browser + `","extensionVersion":"` + version + `"}`}))
	}
	if get() {
		t.Error("nobody has said yet which extension asks")
	}
	usage("chrome", "0.9.0")
	if !get() {
		t.Error("the only browser is current")
	}
	if st := usage("firefox", "0.7.3"); st.Searches {
		t.Error("the older Firefox extension is told to go on")
	}
	if get() {
		t.Error("the question may come from the older extension")
	}
	if st := usage("chrome", "0.9.0"); !st.Searches || st.SearchSummaryKey == "" {
		t.Error("the current one names its version, so it may report")
	}
	r.now = r.now.Add(6 * time.Minute)
	usage("chrome", "0.9.0")
	if !get() {
		t.Error("the older browser has been closed for six minutes")
	}
	if st := decodeState(t, r.do(req{path: "/v1/state", token: tokB})); st.Searches {
		t.Error("one child's browser speaks for another child")
	}
	for _, v := range []string{"0.9.0", "0.9.1", "0.10.0", "1.0.0", "0.9.0.1"} {
		if st := usage("chrome", v); !st.Searches {
			t.Errorf("version %s must be able to report", v)
		}
	}
	for _, v := range []string{"", "0.8.99", "0.9", "dev", "0.09.0", "99999999.0.0"} {
		if st := usage("chrome", v); st.Searches {
			t.Errorf("version %q must not", v)
		}
	}
}

// The parent switches reporting off and on again: nothing gathered before the decision may come in later.
func TestSearchSummaryAfterTheParentsDecision(t *testing.T) {
	r := newRig(t)
	st, _ := r.report(t, tokA, "")
	first := st.SearchSummaryKey
	set := func(i int, off bool) {
		t.Helper()
		if err := r.s.update(func(c *core.Config) error { c.Accounts[i].SearchesOff = off; return nil }); err != nil {
			t.Fatal(err)
		}
	}
	set(0, true)
	st, _ = r.report(t, tokA, batch(first, batch1, `"learning":5`))
	if st.Searches || st.SearchSummaryKey != "" || st.SearchSummaryAck != "" || len(r.topics(kidA)) != 0 {
		t.Fatalf("switched off, yet counted: %+v", r.topics(kidA))
	}
	if d := r.s.Store.Today(kidA); d.BrowseSec == 0 {
		t.Fatal("the time must go on counting without the search report")
	}
	set(0, false)
	st, _ = r.report(t, tokA, batch(first, batch1, `"learning":5`))
	if st.SearchSummaryAck != "" || len(r.topics(kidA)) != 0 {
		t.Fatal("a report from before the decision was counted")
	}
	second := st.SearchSummaryKey
	if second == first || !keyRe.MatchString(second) {
		t.Fatalf("the key must change: %q %q", first, second)
	}
	if st, _ = r.report(t, tokA, batch(second, batch1, `"learning":5`)); st.SearchSummaryAck != batch1 {
		t.Fatal("a report under the new key was refused")
	}
	// An unrelated change, and a change for the other child, leave the key alone.
	if err := r.s.update(func(c *core.Config) error { c.Accounts[0].BrowseMin = 45; return nil }); err != nil {
		t.Fatal(err)
	}
	set(1, true)
	if st, _ = r.report(t, tokA, ""); st.SearchSummaryKey != second {
		t.Error("an unrelated change replaced the key")
	}
}

func TestSearchSummaryStaysWithItsChild(t *testing.T) {
	r := newRig(t)
	a, _ := r.report(t, tokA, "")
	b, _ := r.report(t, tokB, "")
	if a.SearchSummaryKey == b.SearchSummaryKey {
		t.Fatal("two children share a key")
	}
	if st, _ := r.report(t, tokB, batch(a.SearchSummaryKey, batch1, `"learning":5`)); st.SearchSummaryAck != "" {
		t.Fatal("one child's report was taken for the other")
	}
	r.wantTopics(t, kidA, map[string]int{})
	r.wantTopics(t, kidB, map[string]int{})
	// A new connection code (the account was set up again): the old key ends.
	if err := r.s.update(func(c *core.Config) error { c.Accounts[0].Token = strings.Repeat("c", len(tokA)); return nil }); err != nil {
		t.Fatal(err)
	}
	if st, _ := r.report(t, strings.Repeat("c", len(tokA)), batch(a.SearchSummaryKey, batch1, `"learning":5`)); st.SearchSummaryAck != "" || st.SearchSummaryKey == a.SearchSummaryKey {
		t.Fatal("the key outlived the connection code")
	}
	if _, code := r.report(t, tokA, batch(a.SearchSummaryKey, batch1, `"learning":5`)); code != http.StatusUnauthorized {
		t.Fatalf("the old code still works: %d", code)
	}
	r.wantTopics(t, kidA, map[string]int{})
}

func TestSearchSummaryAcrossMidnightAndRestart(t *testing.T) {
	r := newRig(t)
	r.s.Store.Path = filepath.Join(t.TempDir(), "usage.json")
	st, _ := r.report(t, tokA, "")
	first := st.SearchSummaryKey
	if st, _ = r.report(t, tokA, batch(first, batch1, `"learning":5`)); st.SearchSummaryAck != batch1 {
		t.Fatal("refused")
	}
	if err := r.s.Store.Save(); err != nil {
		t.Fatal(err)
	}
	// The program starts again before the extension saw the answer, and the file is all that is left.
	again, err := store.Open(r.s.Store.Path, func() time.Time { return r.now })
	if err != nil {
		t.Fatal(err)
	}
	next := newRig(t)
	next.s.Store = again
	if st, _ = next.report(t, tokA, batch(first, batch1, `"learning":5`)); st.SearchSummaryAck != "" {
		t.Fatal("a key from before the restart is accepted")
	}
	next.wantTopics(t, kidA, map[string]int{"learning": 5})
	if st.SearchSummaryKey == first {
		t.Fatal("the key must change at a restart")
	}
	// Midnight.
	day := st.SearchSummaryKey
	next.now = time.Date(2026, 11, 4, 0, 0, 30, 0, next.now.Location())
	if st, _ = next.report(t, tokA, batch(day, batch2, `"nature":5`)); st.SearchSummaryAck != "" || st.SearchSummaryKey == day {
		t.Fatal("yesterday's report was counted today")
	}
	next.wantTopics(t, kidA, map[string]int{"learning": 5})
}

func TestNoSearchSummaryInParentModeOrBeforeSetup(t *testing.T) {
	r := newRig(t)
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}, true }}
	st, _ := r.report(t, tokA, "")
	key := st.SearchSummaryKey
	if key == "" {
		t.Fatal("no key in child mode")
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"parent"}, "idle": {"17"}}, base)
	st, _ = r.report(t, tokA, batch(key, batch1, `"learning":5`))
	if st.Access == nil || st.Access.Mode != "parent" {
		t.Fatalf("not in Parent mode: %+v", st.Access)
	}
	if st.Searches || st.SearchSummaryKey != "" || st.SearchSummaryAck != "" || len(r.topics(kidA)) != 0 {
		t.Fatalf("an adult's searches were counted: %+v", r.topics(kidA))
	}

	r = newRig(t)
	r.cfg.SetupPending = true
	st, _ = r.report(t, tokA, "")
	if st.Searches || st.SearchSummaryKey != "" {
		t.Fatal("reporting starts before the parent has finished the setup")
	}
}

func TestSearchSummariesAtTheSameTime(t *testing.T) {
	r := newRig(t)
	st, _ := r.report(t, tokA, "")
	key := st.SearchSummaryKey
	var wg sync.WaitGroup
	for i := 0; i < 24; i++ {
		id := batch1
		if i%2 == 1 {
			id = batch2
		}
		wg.Go(func() {
			w := r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","extensionVersion":"0.9.0"` + batch(key, id, `"learning":5`) + `}`})
			if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"searchSummaryAck":"`+id+`"`) {
				t.Errorf("status %d", w.Code)
			}
		})
	}
	wg.Wait()
	r.wantTopics(t, kidA, map[string]int{"learning": 10})
}

// A program that keeps sending batches cannot fill the memory or the file.
func TestSearchSummaryLimits(t *testing.T) {
	r := newRig(t)
	st, _ := r.report(t, tokA, "")
	first := st.SearchSummaryKey
	key := first
	for i := 0; i < 1300; i++ {
		if i%200 == 0 {
			r.now = r.now.Add(time.Minute) // within the requests allowed in a minute
		}
		st, code := r.report(t, tokA, batch(key, fmt.Sprintf("%032x", i), `"learning":100`))
		if code != http.StatusOK {
			t.Fatalf("report %d: %d", i, code)
		}
		key = st.SearchSummaryKey
	}
	if key == first {
		t.Error("the list of counted reports only grows")
	}
	r.wantTopics(t, kidA, map[string]int{"learning": store.MaxTopicPerDay})
}
