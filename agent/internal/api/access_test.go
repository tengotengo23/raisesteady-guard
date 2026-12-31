package api

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// change asks for a mode in the console's own session.
func (g *AccessGate) change(c core.Config, i int, mode string, now time.Time) bool {
	user, _ := g.Read()
	return g.grant(c, i, mode, now, user.Account(), "", nil)
}

func TestParentPrivacyAndHandoff(t *testing.T) {
	r := newRig(t)
	user := Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, true }}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	other := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	other.login("2468")
	stale := other.csrf()
	start := func(idle string) {
		b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"parent"}, "idle": {idle}}, base)
	}
	for _, bad := range []string{"0", "31", "01", "-1", "3.5"} {
		start(bad)
		if r.s.state(r.cfg, 0).Access.Mode != "child" {
			t.Fatal(bad)
		}
	}
	start("17")
	other.send("POST", "/parent/access", url.Values{"csrf": {stale}, "a": {"0"}, "mode": {"together"}, "idle": {"3"}}, base)
	if v := r.s.state(r.cfg, 0).Access; v.Mode != "parent" || v.Idle != 17 || len(r.s.sessions) != 0 {
		t.Fatal(v)
	}
	post := func(path, body string) int {
		return r.do(req{method: "POST", path: "/v1/" + path, token: tokA, body: body}).Code
	}
	event := `{"type":"blocked","reason":"content","domain":"private.example"}`
	if post("event", event) != 200 || post("request", `{"kind":"site","domain":"private.example"}`) != 403 ||
		post("usage", `{"browser":"chrome","browseSec":9,"domains":{"private.example":9},"searches":{"private":1}}`) != 200 {
		t.Fatal("parent event handling")
	}
	report, domains := r.s.Store.Report(kidA, 1)
	if report[0].Blocked+len(domains)+r.s.Store.Today(kidA).BrowseSec+len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatal("parent data in child report")
	}
	for n := 1; n <= 360; n++ {
		r.now = r.now.Add(10 * time.Second)
		user.Last = r.now
		if (r.s.state(r.cfg, 0).Access.Mode == "parent") != (n < 360) {
			t.Fatalf("hour cap at tick %d", n)
		}
	}
	status := post("event", event)
	report, _ = r.s.Store.Report(kidA, 1)
	if status != 200 || report[0].ByReason["content"] != 1 {
		t.Fatal("child reports must resume")
	}
}

func TestSupervisedVideoHandoff(t *testing.T) {
	r := newRig(t)
	active := false
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return Console{ID: 1, SID: kidA, Logon: 1, Last: r.now}, active }}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	const id = "A0bc-def_G1"
	if r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"video","videoId":"A0bc-def_G1"}`}).Code != 200 {
		t.Fatal("request")
	}
	request := r.s.Store.Requests(kidA)[0]
	form := url.Values{"csrf": {b.csrf()}, "a": {"0"}, "answer": {"supervise"}, "id": {request.ID}}
	b.send("POST", "/parent/request", form, base)
	if len(r.s.Store.Requests(kidA)) != 1 || r.s.state(r.cfg, 0).VideoPass != nil {
		t.Fatal("inactive console")
	}
	active = true
	b.send("POST", "/parent/request", form, base)
	st := r.s.state(r.cfg, 0)
	if st.VideoPass == nil || st.VideoPass.VideoID != id || st.VideoPass.RemainingMS > 900000 || !st.Access.Supervised ||
		st.Access.Mode != "together" || len(st.Allow) > 0 || st.ExtraMin != 0 || r.s.state(r.cfg, 1).VideoPass != nil ||
		len(r.s.sessions) != 0 || len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatal("supervised scope")
	}
	active = false
	if r.s.state(r.cfg, 0).VideoPass != nil {
		t.Fatal("pass survived lock")
	}
	active = true
	r.s.Access.change(r.cfg, 0, "together", r.now)
	if r.s.state(r.cfg, 0).VideoPass != nil {
		t.Fatal("replayed after unlock")
	}
}

// P2-418 (G12): while Watch together runs, the block page asks /v1/request-state. The supervised grant lives in
// AccessGate, not among the ordinary video passes, so the page read "expired" for a permission that was still
// active. The status answer only reads the grant: it never starts, renews or revives one.
func TestWatchTogetherRequestState(t *testing.T) {
	r := newRig(t)
	active := true
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return Console{ID: 1, SID: kidA, Logon: 1, Last: r.now}, active }}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	const one, other = `{"kind":"video","videoId":"A0bc-def_G1"}`, `{"kind":"video","videoId":"A0bc-def_G2"}`
	state := func(token, body string) (string, int64) {
		t.Helper()
		w := r.do(req{method: "POST", path: "/v1/request-state", token: token, body: body})
		var out struct {
			State       string `json:"state"`
			RemainingMS int64  `json:"remainingMs"`
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("request-state %s: %d %s", body, w.Code, w.Body)
		}
		return out.State, out.RemainingMS
	}
	if st, _ := state(tokA, one); st != "none" || r.s.state(r.cfg, 0).Access.Mode != "child" {
		t.Fatal("a status answer started something:", st)
	}
	if r.do(req{method: "POST", path: "/v1/request", token: tokA, body: one}).Code != 200 {
		t.Fatal("request")
	}
	if st, _ := state(tokA, one); st != "pending" {
		t.Fatal("pending:", st)
	}
	request := r.s.Store.Requests(kidA)[0]
	b.send("POST", "/parent/request", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "answer": {"supervise"}, "id": {request.ID}}, base)
	if v := r.s.state(r.cfg, 0).Access; v.Mode != "together" || !v.Supervised {
		t.Fatal("no Watch together:", v)
	}
	b.login("2468")
	for _, lang := range []string{"en", "ka", "ru"} {
		card := nowCard(t, b.send("GET", "/parent?a=0&lang="+lang, nil, "").Body.String())
		if !strings.Contains(card, "15") || strings.Contains(card, tf(lang, "now_idle", idleMinutes(r.cfg.Accounts[0]))) {
			t.Errorf("%s: Watch together needs its 15-minute cap instead of the one-hour mode limit", lang)
		}
	}
	if r.do(req{method: "POST", path: "/v1/request", token: tokA, body: one}).Code != 200 || len(r.s.Store.Requests(kidA)) != 0 {
		t.Error("a repeated request obscured the active supervised permission")
	}
	if st, ms := state(tokA, one); st != "approved" || ms <= 0 || ms > 15*60*1000 {
		t.Fatalf("an active Watch together read %q, %d ms", st, ms)
	}
	if st, _ := state(tokA, other); st != "none" {
		t.Fatal("another video:", st)
	}
	if st, _ := state(tokB, one); st != "none" {
		t.Fatal("another child:", st)
	}
	// The PC is locked: the grant ends, the page says the time is over, and asking again brings nothing back.
	active = false
	if st, _ := state(tokA, one); st != "expired" {
		t.Fatal("ended grant:", st)
	}
	active = true
	if st, _ := state(tokA, one); st != "expired" || r.s.state(r.cfg, 0).VideoPass != nil {
		t.Fatal("a status answer revived the grant:", st)
	}
}

func TestSharedAccess(t *testing.T) {
	r := newRig(t)
	active := true
	user := Console{ID: 1, SID: kidA, Logon: 900, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, active }}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	mode := func(tok string) string { return decodeState(t, r.do(req{path: "/v1/state", token: tok})).Access.Mode }
	start := func(action, idle, csrf string) {
		b.send("POST", "/parent/access", url.Values{"mode": {action}, "idle": {idle}, "csrf": {csrf}, "a": {"0"}}, base)
	}
	if v := r.s.state(r.cfg, 0).Access; v.Idle != 10 || v.Mode != "child" {
		t.Fatal(v)
	}
	start("parent", "5", "")
	if mode(tokA) != "child" {
		t.Fatal("without login")
	}
	b.login("2468")
	start("parent", "5", "stale")
	if mode(tokA) != "child" {
		t.Fatal("forged CSRF")
	}
	start("parent", "1", b.csrf())
	if mode(tokA) != "parent" || mode(tokB) != "child" || r.cfg.Accounts[0].ReturnMinutes != 1 {
		t.Fatal("scope or preference")
	}
	if strings.Contains(b.send("GET", "/parent", nil, "").Body.String(), "id=\"pcIdle\"") {
		t.Fatal("panel stayed signed in")
	}
	for j := 0; j < 5; j++ {
		r.now = r.now.Add(10 * time.Second)
		if mode(tokA) != "parent" {
			t.Fatal("early end")
		}
	}
	r.now = r.now.Add(11 * time.Second)
	user.Last = r.now
	if mode(tokA) != "child" {
		t.Fatal("renewed on late input")
	}
	begin := func() {
		user.Last = r.now
		if !r.s.Access.change(r.cfg, 0, "together", r.now) || mode(tokA) != "together" {
			t.Fatal("missing co-use")
		}
	}
	begin()
	for j := 0; j < 7; j++ {
		r.now = r.now.Add(10 * time.Second)
		user.Last = r.now
		if mode(tokA) != "together" {
			t.Fatal("active expired")
		}
	}
	active = false
	if mode(tokA) != "child" {
		t.Fatal("locked console")
	}
	active = true
	if mode(tokA) != "child" {
		t.Fatal("restored after unlock")
	}
	begin()
	user.Epoch++ // locked and unlocked again between two looks
	if mode(tokA) != "child" {
		t.Fatal("survived a lock")
	}
	begin()
	user.Logon++
	if mode(tokA) != "child" {
		t.Fatal("re-login")
	}
	begin()
	r.cfg.SettingsVersion++
	if mode(tokA) != "child" {
		t.Fatal("settings changed")
	}
	begin()
	if r.do(req{path: "/v1/child", method: "POST", token: tokA, body: "{}"}).Code != 200 || mode(tokA) != "child" {
		t.Fatal("one-click return")
	}
	begin()
	r.now = r.now.Add(time.Hour)
	user.Last = r.now
	if mode(tokA) != "child" {
		t.Fatal("resume")
	}
	user.SID = kidB
	if r.s.Access.change(r.cfg, 0, "parent", r.now) {
		t.Fatal("wrong Windows user")
	}
}

// Windows' answer about the last key press may be some seconds old. A parent who
// has just come back must not be refused for that, nor lose the mode at once.
func TestAccessAsksAgain(t *testing.T) {
	r := newRig(t)
	r.cfg.Accounts[0].ReturnMinutes = 1
	at := func(last time.Time) Console { return Console{ID: 1, SID: kidA, Logon: 7, Last: last} }
	begin := r.now
	old, latest := at(begin), at(begin)
	r.s.Access = &AccessGate{
		Read:    func() (Console, bool) { return old, true },
		ReadNow: func() (Console, bool) { old = latest; return old, true }, // serves Read too from then on
	}
	mode := func() string { return r.s.state(r.cfg, 0).Access.Mode }
	// The old answer says 59 seconds, then more than the limit; the parent is here.
	for _, away := range []time.Duration{59 * time.Second, 64 * time.Second} {
		old = at(begin)
		r.now = begin.Add(away)
		latest = at(r.now)
		if !r.s.Access.change(r.cfg, 0, "together", r.now) || mode() != "together" {
			t.Fatalf("%v after the old answer: %s", away, mode())
		}
		r.now = r.now.Add(4 * time.Second)
		if mode() != "together" {
			t.Fatalf("%v after the old answer: ended 4 seconds later", away)
		}
	}
	// Used two seconds before the limit, which the old answer does not know yet.
	start := latest.Last
	for r.now.Before(start.Add(55 * time.Second)) {
		r.now = r.now.Add(5 * time.Second)
		mode()
	}
	latest = at(start.Add(58 * time.Second))
	r.now = start.Add(61 * time.Second)
	if mode() != "together" {
		t.Fatal("ended although somebody was there before the limit")
	}
	// Then nobody: it ends when the limit is reached, and later use brings nothing back.
	for r.now.Before(start.Add(116 * time.Second)) {
		r.now = r.now.Add(5 * time.Second)
		if mode() != "together" {
			t.Fatalf("ended early, %v after the start", r.now.Sub(start))
		}
	}
	r.now = start.Add(118 * time.Second)
	if mode() != "child" {
		t.Fatal("stayed although nobody was there")
	}
	latest = at(r.now)
	if mode() != "child" {
		t.Fatal("came back by itself")
	}
	// Without a fresh answer there is no mode.
	r.s.Access.ReadNow = func() (Console, bool) { return Console{}, false }
	if r.s.Access.change(r.cfg, 0, "together", r.now) {
		t.Fatal("started without an answer")
	}
}

// Someone else can sit at the computer while a parent is signed in over remote desktop, or while the
// parent's own session waits in the background. Their choice must not open the computer for that person.
func TestModesStartOnlyAtTheComputer(t *testing.T) {
	r := newRig(t)
	atDesk := Console{ID: 2, SID: kidA, Logon: 900, Epoch: 4, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return atDesk, true }}
	from := atDesk
	r.s.ParentAccount = func(string, int) string { return from.Account() }
	mode := func() string { return r.s.state(r.cfg, 0).Access.Mode }
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	choose := func(m string) string {
		t.Helper()
		return b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {m}, "idle": {"10"}}, base).Header().Get("Location")
	}
	if r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"video","videoId":"A0bc-def_G1"}`}).Code != 200 {
		t.Fatal("request")
	}
	request := r.s.Store.Requests(kidA)[0]
	for name, away := range map[string]Console{
		"a parent's account over remote desktop": {ID: 3, SID: "S-1-5-21-1-2-3-1000", Logon: 950, Epoch: 4},
		"the same account over remote desktop":   {ID: 3, SID: kidA, Logon: 950, Epoch: 4},
		"an earlier sign-in":                     {ID: 2, SID: kidA, Logon: 800, Epoch: 4},
		"before the last lock":                   {ID: 2, SID: kidA, Logon: 900, Epoch: 3},
	} {
		from = away
		b.login("2468")
		for _, m := range []string{"parent", "together"} {
			if loc := choose(m); !strings.Contains(loc, "err=accessError") || mode() != "child" {
				t.Fatalf("%s started %s: %s, %s", name, m, loc, mode())
			}
		}
		b.send("POST", "/parent/request", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "answer": {"supervise"}, "id": {request.ID}}, base)
		if len(r.s.Store.Requests(kidA)) != 1 || mode() != "child" {
			t.Fatalf("%s started Watch together", name)
		}
	}
	// At the computer both work, and the way back to Child stays open from anywhere.
	from = atDesk
	b.login("2468")
	if loc := choose("parent"); !strings.Contains(loc, "ok=access_parent") || mode() != "parent" {
		t.Fatal("at the computer:", loc, mode())
	}
	from = Console{ID: 3, SID: kidA, Logon: 950, Epoch: 4}
	b.login("2468")
	if loc := choose("child"); !strings.Contains(loc, "ok=access_child") || mode() != "child" {
		t.Fatal("back to Child from elsewhere:", loc, mode())
	}
}

// Every browser and the service's own loop ask for themselves, so requests overlap: one that read the clock first
// can be answered second. That must not end a mode, and it must not lengthen one or bring it back.
func TestAccessOverlappingRequests(t *testing.T) {
	r := newRig(t)
	r.cfg.Accounts[0].ReturnMinutes = 1
	start := r.now
	user := Console{ID: 1, SID: kidA, Logon: 1, Last: start}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, true }}
	mode := func(at time.Duration) string {
		return r.s.Access.View(r.cfg, r.cfg.Accounts[0], start.Add(at)).Mode
	}
	for _, m := range []string{"parent", "together"} {
		user.Last = start
		if !r.s.Access.change(r.cfg, 0, m, start) {
			t.Fatal(m, "did not start")
		}
		for _, at := range []time.Duration{
			-2 * time.Millisecond, // asked before the choice, answered after it
			3 * time.Second,
			3*time.Second - time.Millisecond,
			9 * time.Second,
			4 * time.Second, // waited five seconds on a slow computer
		} {
			if got := mode(at); got != m {
				t.Fatalf("%s ended by a request from %v: %s", m, at, got)
			}
		}
		// Somebody used the mouse while the request waited for its answer.
		user.Last = start.Add(17 * time.Second)
		if got := mode(12 * time.Second); got != m {
			t.Fatalf("%s ended by a late answer: %s", m, got)
		}
		// Nobody is there from 17 seconds on. An older request does not move the end.
		for _, at := range []int{30, 45, 60, 76, 70} {
			if got := mode(time.Duration(at) * time.Second); got != m {
				t.Fatalf("%s ended after %d s: %s", m, at, got)
			}
		}
		for _, at := range []int{77, 76, 60} {
			if got := mode(time.Duration(at) * time.Second); got != "child" {
				t.Fatalf("%s goes on after %d s", got, at)
			}
		}
		// A clock that was set back is not an overlap.
		user.Last = start
		if !r.s.Access.change(r.cfg, 0, m, start) || mode(-time.Minute) != "child" || mode(time.Second) != "child" {
			t.Fatal(m, "goes on with the clock set back")
		}
	}
}

// The same with the real clock: two browsers and the service's loop at once.
func TestAccessWithSeveralBrowsers(t *testing.T) {
	r := newRig(t)
	r.s.Now = time.Now
	r.s.Access = &AccessGate{Read: func() (Console, bool) {
		return Console{ID: 1, SID: kidA, Logon: 1, Last: time.Now()}, true
	}}
	if !r.s.Access.change(r.cfg, 0, "parent", time.Now()) {
		t.Fatal("did not start")
	}
	var asked, ended atomic.Int64
	var all sync.WaitGroup
	end := time.Now().Add(300 * time.Millisecond)
	for range 2 {
		all.Go(func() {
			for time.Now().Before(end) {
				asked.Add(1)
				if r.s.state(r.cfg, 0).Access.Mode != "parent" {
					ended.Add(1)
				}
			}
		})
	}
	all.Go(func() {
		for time.Now().Before(end) {
			r.s.Access.Poll(r.cfg, r.s.now())
		}
	})
	all.Wait()
	if asked.Load() < 100 || ended.Load() != 0 {
		t.Fatalf("Parent mode ended by itself: %d of %d answers", ended.Load(), asked.Load())
	}
}
