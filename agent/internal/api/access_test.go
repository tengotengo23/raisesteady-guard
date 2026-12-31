package api

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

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
