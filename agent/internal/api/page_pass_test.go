package api

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// P2-418 (G06, G11): a child can ask for one page of a blocked site. The parent can allow that page once,
// the whole site for a while, the site for good, or say no; each is a separate, labelled choice.

const (
	levers   = "/science/levers"
	cups     = "/science/cups"
	refOne   = "0123456789abcdef0123456789abcdef"
	refTwo   = "fedcba9876543210fedcba9876543210"
	refThree = "00112233445566778899aabbccddeeff"
)

func pageBody(ref, path string) string {
	return `{"kind":"site","domain":"games.example","page":{"ref":"` + ref + `","path":"` + path + `"}}`
}

// pageKit is the child's side (the extension's calls) and the parent's side (a signed-in browser).
type pageKit struct {
	t *testing.T
	r *rig
	b *browser
}

func newPageKit(t *testing.T) *pageKit {
	r := newRig(t) // Tuesday 15:00
	if err := r.s.update(func(c *core.Config) error {
		for i := range c.Accounts {
			c.Accounts[i].Block = append(c.Accounts[i].Block, "games.example")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return &pageKit{t: t, r: r, b: &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}}
}

func (k *pageKit) post(tok, path, body string) map[string]any {
	k.t.Helper()
	w := k.r.do(req{method: "POST", path: path, token: tok, body: body})
	if w.Code != http.StatusOK {
		k.t.Fatalf("%s %s: %d %s", path, body, w.Code, w.Body)
	}
	var m map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
		k.t.Fatal(err)
	}
	return m
}

func (k *pageKit) ask(ref, path string) map[string]any {
	k.t.Helper()
	return k.post(tokA, "/v1/request", pageBody(ref, path))
}

func (k *pageKit) state(ref, path string) string {
	k.t.Helper()
	s, _ := k.post(tokA, "/v1/request-state", pageBody(ref, path))["state"].(string)
	return s
}

func (k *pageKit) open(ref string) map[string]any {
	k.t.Helper()
	return k.post(tokA, "/v1/page-open", `{"ref":"`+ref+`"}`)
}

func (k *pageKit) page(b *browser, lang string) string {
	k.t.Helper()
	return b.send("GET", "/parent?lang="+lang+"&a=0&sec=requests", nil, self).Body.String()
}

func (k *pageKit) answer(b *browser, id, ans string, until time.Time) string {
	k.t.Helper()
	v := url.Values{"csrf": {b.csrf()}, "a": {"0"}, "id": {id}, "answer": {ans}, "lang": {"en"}}
	if !until.IsZero() {
		v.Set("until", strconv.FormatInt(until.UnixMilli(), 10))
	}
	return b.send("POST", "/parent/request", v, self).Header().Get("Location")
}

func (k *pageKit) requestID() string {
	k.t.Helper()
	qs := k.r.s.Store.Requests(kidA)
	if len(qs) != 1 {
		k.t.Fatalf("want one request, have %d", len(qs))
	}
	return qs[0].ID
}

func TestPageRequestAfterBrowserRestart(t *testing.T) {
	k := newPageKit(t)
	k.b.login("2468")
	k.ask(refOne, levers)
	old := k.requestID()
	if got := k.state(refTwo, levers); got != "none" {
		t.Errorf("new session cannot claim the old answer and must be able to ask: %s", got)
	}
	k.ask(refTwo, levers)
	if k.requestID() == old {
		t.Error("the old parent form can still answer a replacement request")
	}
	if loc := k.answer(k.b, old, "allow", time.Time{}); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("stale permanent answer accepted: %s", loc)
	}
	if k.state(refTwo, levers) != "pending" {
		t.Fatal("new request disappeared")
	}
}

func TestPageKindCannotFallBackToSite(t *testing.T) {
	k := newPageKit(t)
	body := strings.Replace(pageBody(refOne, levers), `"site"`, `"page"`, 1)
	if m := k.post(tokA, "/v1/request", body); m["ok"] != true || k.state(refOne, levers) != "pending" {
		t.Fatalf("page request: %v", m)
	}
	w := k.r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"page","domain":"games.example"}`})
	if w.Code != http.StatusBadRequest || !k.r.s.Store.Requests(kidA)[0].PageOnce {
		t.Fatal("accepted a page request without a page")
	}
}

func TestSiteRefusalClosesPendingPages(t *testing.T) {
	k := newPageKit(t)
	k.b.login("2468")
	k.ask(refOne, levers)
	old := k.requestID()
	k.post(tokA, "/v1/request", `{"kind":"site","domain":"games.example"}`)
	k.answer(k.b, k.r.s.Store.Requests(kidA)[0].ID, "no", time.Time{})
	if got := k.state(refOne, levers); got != "declined" {
		t.Errorf("site refusal left a pending page: %s", got)
	}
	if loc := k.answer(k.b, old, "page", k.r.now.Add(time.Hour)); !strings.Contains(loc, "err=req_gone") {
		t.Fatal("a stale page form overrode the site refusal")
	}
}

func TestNewBroaderBlockEndsSiteGrant(t *testing.T) {
	k := newPageKit(t)
	k.b.login("2468")
	k.post(tokA, "/v1/request", `{"kind":"site","domain":"class.games.example"}`)
	k.answer(k.b, k.requestID(), "hour", k.r.now.Add(time.Hour))
	state := func() State { return decodeState(t, k.r.do(req{path: "/v1/state", token: tokA})) }
	if len(state().Sites) != 1 {
		t.Fatal("explicit approval did not lift the existing broader block")
	}
	k.r.setSettings(0, func(s *core.Settings) { s.Block = append(s.Block, "class.games.example") })
	if len(state().Sites) != 0 {
		t.Error("new exact block did not take effect")
	}
	k.r.setSettings(0, func(s *core.Settings) { s.Block = []string{"games.example"} })
	if len(state().Sites) != 0 {
		t.Fatal("the old grant returned after a parent block")
	}
	k.post(tokA, "/v1/request", `{"kind":"site","domain":"class.school.example"}`)
	k.answer(k.b, k.requestID(), "hour", k.r.now.Add(time.Hour))
	k.r.setSettings(0, func(s *core.Settings) { s.Block = append(s.Block, "school.example") })
	if len(state().Sites) != 0 {
		t.Fatal("a new block of a broader domain was lifted")
	}
}

func TestPageEndInvalidatesAnotherWaitingFormForThatPage(t *testing.T) {
	k := newPageKit(t)
	k.b.login("2468")
	k.ask(refOne, levers)
	k.answer(k.b, k.requestID(), "page", k.r.now.Add(time.Hour))
	if k.open(refOne)["ok"] != true {
		t.Fatal("visit did not start")
	}
	k.ask(refTwo, levers)
	old := k.requestID()
	k.ask(refThree, cups)
	k.answer(k.b, refOne, "revoke-page", time.Time{})
	if k.state(refTwo, levers) != "revoked" || k.state(refThree, cups) != "pending" {
		t.Error("End now must answer only the matching page")
	}
	if loc := k.answer(k.b, old, "page", k.r.now.Add(time.Hour)); !strings.Contains(loc, "err=req_gone") {
		t.Fatal("a stale form undid End now")
	}
}

func TestPauseBetweenPollsEndsOpenVisit(t *testing.T) {
	k := newPageKit(t)
	k.b.login("2468")
	k.ask(refOne, levers)
	k.answer(k.b, k.requestID(), "page", k.r.now.Add(time.Hour))
	if k.open(refOne)["ok"] != true {
		t.Fatal("visit did not start")
	}
	for _, dur := range []string{"30", "resume"} {
		w := k.b.send("POST", "/parent/pause", url.Values{"csrf": {k.b.csrf()}, "a": {"0"}, "dur": {dur}}, self)
		if !strings.Contains(w.Header().Get("Location"), "ok=pause_saved") {
			t.Fatal("pause form failed")
		}
	}
	if st := decodeState(t, k.r.do(req{path: "/v1/state", token: tokA})); len(st.Pages) != 0 {
		t.Fatal("the open visit survived a pause between extension polls")
	}
}

func TestInterleavedRequestsAndSiteState(t *testing.T) {
	k := newPageKit(t)
	k.b.login("2468")
	const site = `{"kind":"site","domain":"games.example"}`
	const video = `{"kind":"video","videoId":"A0bc-def_G1"}`
	const extra = `{"kind":"time"}`
	for i := 0; i < 2; i++ {
		for _, body := range []string{site, video, extra} {
			if m := k.post(tokA, "/v1/request", body); m["dup"] != (i == 1) {
				t.Errorf("round %d: %s: %v", i, body, m)
			}
		}
	}
	qs := k.r.s.Store.Requests(kidA)
	if len(qs) != 3 {
		t.Errorf("got %d pending requests, want 3", len(qs))
	}
	k.answer(k.b, qs[len(qs)-1].ID, "hour", k.r.now.Add(time.Hour))
	if st := k.post(tokA, "/v1/request-state", site); st["siteOpen"] != true || st["state"] != "none" {
		t.Fatalf("the extension cannot tell an allowed site from a lost request: %v", st)
	}
}

func TestPageOnce(t *testing.T) {
	k := newPageKit(t)
	r := k.r
	at := func(h, m int) time.Time { return time.Date(2026, 11, 3, h, m, 0, 0, time.Local) }

	// Ana asks twice and reloads: one request waits. After a browser restart the extension has a new
	// reference for the same page; the request keeps one entry and takes the newest reference.
	for _, ref := range []string{refOne, refOne, refTwo} {
		if m := k.ask(ref, levers); m["ok"] != true {
			t.Fatalf("ask: %v", m)
		}
	}
	if qs := r.s.Store.Requests(kidA); len(qs) != 1 || !qs[0].PageOnce || qs[0].Path != levers || qs[0].Ref != refTwo || qs[0].Domain != "games.example" {
		t.Fatalf("one page request with the newest reference: %+v", qs)
	}
	if k.state(refTwo, levers) != "pending" || k.state(refTwo, cups) != "none" {
		t.Fatal("only the asked page waits")
	}
	id := k.requestID()

	// The parent sees who asks, the exact page, the one visit and its end first, then the other choices.
	k.b.login("2468")
	p := k.page(k.b, "en")
	want := []string{
		"<span>Ana asks to open this page:</span>",
		"<span>games.example/science/levers</span>",
		`<span class="muted" id="page-hint-` + id + `">One visit, until 16:00. Other pages of the site stay blocked.</span>`,
		`<button type="submit" class="btn" name="answer" value="page" aria-describedby="page-hint-` + id + `">Allow this page once</button>`,
		`<button type="submit" class="btn ghost" name="answer" value="hour">Allow the whole site until 16:00</button>`,
		`<button type="submit" class="btn ghost" name="answer" value="allow">Allow this site permanently</button>`,
		`<button type="submit" class="btn ghost" name="answer" value="no">`,
	}
	last := -1
	for _, s := range want {
		i := strings.Index(p, s)
		if i < 0 || i < last {
			t.Fatalf("missing or out of order: %s\n%s", s, p)
		}
		last = i
	}
	if strings.Contains(p, refTwo) {
		t.Fatal("the reference is the extension's, not the parent's")
	}
	for _, lang := range []string{"ka", "ru"} {
		pl := k.page(k.b, lang)
		for _, key := range []string{"req_page_once"} {
			if !strings.Contains(pl, T(lang, key)) {
				t.Fatalf("%s: %s missing", lang, key)
			}
		}
		if !strings.Contains(pl, "games.example/science/levers") || strings.Contains(pl, "Allow this page once") {
			t.Fatalf("%s page", lang)
		}
	}

	// Luka's index cannot answer Ana's request.
	v := url.Values{"csrf": {k.b.csrf()}, "a": {"1"}, "id": {id}, "answer": {"page"}, "lang": {"en"}, "until": {strconv.FormatInt(at(16, 0).UnixMilli(), 10)}}
	if loc := k.b.send("POST", "/parent/request", v, self).Header().Get("Location"); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("another child's answer: %s", loc)
	}

	// "Allow this page once": a pass for this page only; the saved and served lists stay as they were.
	before := r.s.Config().Accounts[0]
	if loc := k.answer(k.b, id, "page", at(16, 0)); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("page once: %s", loc)
	}
	if loc := k.answer(k.b, id, "page", at(16, 0)); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("a second press: %s", loc)
	}
	after := r.s.Config().Accounts[0]
	if strings.Join(after.Allow, ",") != strings.Join(before.Allow, ",") || strings.Join(after.Block, ",") != strings.Join(before.Block, ",") {
		t.Fatalf("the saved lists changed: %v %v", after.Allow, after.Block)
	}
	st := decodeState(t, r.do(req{path: "/v1/state", token: tokA}))
	if containsStr(st.Allow, "games.example") || !containsStr(st.Block, "games.example") || len(st.Sites) != 0 {
		t.Fatalf("a page grant must not touch the site: %+v", st)
	}
	if !st.PageOnce {
		t.Fatal("the state must say that this agent takes page requests, or the extension asks for whole sites only")
	}
	if len(st.Pages) != 1 || st.Pages[0].Ref != refTwo || st.Pages[0].Domain != "games.example" || st.Pages[0].RemainingMS != time.Hour.Milliseconds() || st.Pages[0].Used {
		t.Fatalf("pages: %+v", st.Pages)
	}
	raw := r.do(req{path: "/v1/state", token: tokA}).Body.String()
	if strings.Contains(raw, levers) {
		t.Fatal("/v1/state carries the page's path")
	}
	if stB := decodeState(t, r.do(req{path: "/v1/state", token: tokB})); len(stB.Pages) != 0 {
		t.Fatal("Luka got Ana's page")
	}
	if p = k.page(k.b, "en"); !strings.Contains(p, `<span id="page-pass-0">Ana can open this page once, until 16:00. Pausing the internet, bedtime, homework time and the daily limit still apply.</span><span>games.example/science/levers</span>`) ||
		!strings.Contains(p, `value="revoke-page" aria-describedby="page-pass-0">End now</button>`) {
		t.Fatalf("the parent's list of open pages:\n%s", p)
	}

	// The block page: approved for its own reference only; the visit opens once.
	if k.state(refTwo, levers) != "approved" || k.state(refOne, levers) != "expired" || k.state(refTwo, cups) != "none" {
		t.Fatal("approved is for the reference the request carried, and for that page only")
	}
	if m := k.open(refOne); m["ok"] != false || m["reason"] != "gone" {
		t.Fatalf("an old reference: %v", m)
	}
	r.now = at(15, 10)
	if m := k.open(refTwo); m["ok"] != true || m["domain"] != "games.example" || m["remainingMs"] != float64(50*time.Minute/time.Millisecond) {
		t.Fatalf("open: %v", m)
	}
	if m := k.open(refTwo); m["ok"] != false || m["reason"] != "used" {
		t.Fatalf("a second tab or a saved answer opened it again: %v", m)
	}
	if k.state(refTwo, levers) != "expired" {
		t.Fatal("after the visit the block page says it ended")
	}
	if st = decodeState(t, r.do(req{path: "/v1/state", token: tokA})); len(st.Pages) != 1 || !st.Pages[0].Used {
		t.Fatalf("the open visit stays listed while it lasts: %+v", st.Pages)
	}

	// Leaving the page ends the visit; that is no refusal, so the child may ask again.
	if m := k.post(tokA, "/v1/page-end", `{"ref":"`+refTwo+`"}`); m["ok"] != true {
		t.Fatalf("end: %v", m)
	}
	if st = decodeState(t, r.do(req{path: "/v1/state", token: tokA})); len(st.Pages) != 0 {
		t.Fatal("the visit should be over")
	}
	if k.state(refTwo, levers) != "expired" {
		t.Fatal("an ended visit reads expired")
	}
	if m := k.ask(refTwo, levers); m["ok"] != true {
		t.Fatalf("ask again after leaving: %v", m)
	}

	// The parent signed in at 15:00. Only the page visit lasts beyond 15:10.
	if strings.Contains(k.page(k.b, "en"), "/parent/logout") {
		t.Fatal("a page visit extended the parent session")
	}
	k.b.login("2468")
	// The time runs out at the end the button named.
	if loc := k.answer(k.b, k.requestID(), "page", at(16, 0)); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("page once again: %s", loc)
	}
	r.now = at(16, 0)
	if m := k.open(refTwo); m["ok"] != false || m["reason"] != "gone" {
		t.Fatalf("after the end: %v", m)
	}
	if k.state(refTwo, levers) != "expired" {
		t.Fatal("after the end")
	}

	// "End now" refuses that page until tomorrow; the site and other pages can still be asked for.
	r.now = at(16, 5)
	k.b.login("2468")
	k.ask(refTwo, levers)
	if loc := k.answer(k.b, k.requestID(), "page", at(17, 5)); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("page once a third time: %s", loc)
	}
	if loc := k.answer(k.b, refTwo, "revoke-page", time.Time{}); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("end now: %s", loc)
	}
	if loc := k.answer(k.b, refTwo, "revoke-page", time.Time{}); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("end now twice: %s", loc)
	}
	if m := k.open(refTwo); m["ok"] != false || m["reason"] != "gone" {
		t.Fatalf("an ended page opened: %v", m)
	}
	if k.state(refTwo, levers) != "revoked" {
		t.Fatal("the block page says the parent ended it")
	}
	if m := k.ask(refThree, levers); m["refused"] != "revoked" || len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatalf("the ended page came back the same day: %v", m)
	}
	if m := k.ask(refThree, cups); m["ok"] != true {
		t.Fatalf("another page: %v", m)
	}
	if m := k.post(tokA, "/v1/request", `{"kind":"site","domain":"games.example"}`); m["ok"] != true || m["dup"] == true {
		t.Fatalf("the whole site is a separate request: %v", m)
	}
	if n := len(r.s.Store.Requests(kidA)); n != 2 {
		t.Fatalf("a page and the site wait apart: %d", n)
	}

	// The whole site, chosen from a page request, reads "site" so the block page loads the page itself.
	var cupsID string
	for _, q := range r.s.Store.Requests(kidA) {
		if q.PageOnce {
			cupsID = q.ID
		}
	}
	if loc := k.answer(k.b, cupsID, "hour", at(17, 5)); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("the whole site from a page request: %s", loc)
	}
	if k.state(refThree, cups) != "site" {
		t.Fatalf("got %q", k.state(refThree, cups))
	}
	if st = decodeState(t, r.do(req{path: "/v1/state", token: tokA})); len(st.Sites) != 1 || st.Sites[0].Site != "games.example" || len(st.Pages) != 0 {
		t.Fatalf("the whole site for a while: %+v", st)
	}

	// Bad input never makes a request.
	for _, body := range []string{
		pageBody("short", levers), pageBody(strings.ToUpper(refOne), levers), pageBody(refOne, "science"),
		pageBody(refOne, "/a?b=c"), pageBody(refOne, "/a#b"), pageBody(refOne, "/"+strings.Repeat("a", 200)),
		pageBody(refOne, "/a b"), `{"kind":"video","videoId":"A0bc-def_G1","page":{"ref":"` + refOne + `","path":"/a"}}`,
		`{"kind":"time","page":{"ref":"` + refOne + `","path":"/a"}}`,
	} {
		for _, path := range []string{"/v1/request", "/v1/request-state"} {
			if w := r.do(req{method: "POST", path: path, token: tokA, body: body}); w.Code != http.StatusBadRequest {
				t.Fatalf("%s %s: %d", path, body, w.Code)
			}
		}
	}
	for _, body := range []string{`{"ref":"x"}`, `{}`, `{"ref":"` + strings.ToUpper(refOne) + `"}`} {
		if w := r.do(req{method: "POST", path: "/v1/page-open", token: tokA, body: body}); w.Code != http.StatusBadRequest {
			t.Fatalf("page-open %s: %d", body, w.Code)
		}
	}
}

// P2-418: pause, bedtime, homework time and a used-up day win over a page once or a site for a while, at the
// parent's decision and again when the page opens; the request waits instead of being used up.
func TestTemporaryGrantsYieldToRules(t *testing.T) {
	k := newPageKit(t)
	r := k.r
	k.ask(refOne, levers)
	id := k.requestID()
	k.b.login("2468")
	end := siteEnd(r.now)
	waits := func(name, key string, set func(s *core.Settings)) {
		t.Helper()
		r.setSettings(0, set)
		for _, ans := range []string{"page", "hour"} {
			if loc := k.answer(k.b, id, ans, end); !strings.Contains(loc, "err="+key) {
				t.Fatalf("%s, %s: %s", name, ans, loc)
			}
		}
		st := decodeState(t, r.do(req{path: "/v1/state", token: tokA}))
		if len(r.s.Store.Requests(kidA)) != 1 || len(st.Pages) != 0 || len(st.Sites) != 0 || k.state(refOne, levers) != "pending" {
			t.Fatalf("%s: the request was used up or a grant started", name)
		}
		page := k.b.send("GET", "/parent?lang=en&a=0&sec=requests&err="+key, nil, self).Body.String()
		if want := T("en", key); !strings.Contains(page, strings.ReplaceAll(want, "'", "&#39;")) {
			t.Fatalf("%s: the page does not explain it", name)
		}
	}
	waits("pause", "req_wait_site_pause", func(s *core.Settings) { s.PauseUntil = r.now.Add(time.Hour).Format(time.RFC3339) })
	waits("bedtime", "req_wait_site_bed", func(s *core.Settings) { s.PauseUntil, s.Bedtime = "", core.Bedtime{Start: "14:30", End: "07:00"} })
	waits("homework", "req_wait_site_hw", func(s *core.Settings) {
		s.Bedtime, s.Homework = core.Bedtime{Start: "21:00", End: "07:00"}, core.Window{On: true, Start: "14:00", End: "16:00"}
	})
	r.setSettings(0, func(s *core.Settings) { s.Homework.On, s.BrowseMin = false, 1 })
	for total := 30; r.s.Store.Today(kidA).BrowseSec < 60 && total <= 600; total += 30 {
		r.now = r.now.Add(30 * time.Second) // usage counts only time that really passed
		r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","browseSec":` + strconv.Itoa(total) + `}`})
	}
	if used := r.s.Store.Today(kidA).BrowseSec; used < 60 {
		t.Fatalf("the fixture did not use up the minute: %d s", used)
	}
	k.b.login("2468")
	end = siteEnd(r.now)
	waits("time used up", "req_wait_site_time", func(s *core.Settings) {})

	// Allowed once the rules allow it; homework that starts before the visit keeps the page shut, and the
	// pass stays unused for when homework ends.
	r.setSettings(0, func(s *core.Settings) { s.BrowseMin = 600 })
	if loc := k.answer(k.b, id, "page", end); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("approval after the rules allow it: %s", loc)
	}
	from := r.now.Add(-time.Minute).Format("15:04")
	to := r.now.Add(10 * time.Minute).Format("15:04")
	r.setSettings(0, func(s *core.Settings) { s.Homework = core.Window{On: true, Start: from, End: to} })
	if m := k.open(refOne); m["ok"] != false || m["reason"] != "hw" {
		t.Fatalf("homework at the visit: %v", m)
	}
	r.setSettings(0, func(s *core.Settings) { s.Homework.On = false })
	if m := k.open(refOne); m["ok"] != true {
		t.Fatalf("after homework: %v", m)
	}
}

// P2-418: two parents answer the same request from two browsers. Whoever comes second finds it answered,
// and nothing of the second answer is kept.
func TestPageAnsweredByTwoParents(t *testing.T) {
	k := newPageKit(t)
	r := k.r
	end := siteEnd(r.now)
	mum := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	dad := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	mum.login("2468")
	dad.login("2468")

	k.ask(refOne, levers)
	id := k.requestID()
	k.page(mum, "en")
	k.page(dad, "en")
	if loc := k.answer(mum, id, "page", end); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("first answer: %s", loc)
	}
	if loc := k.answer(dad, id, "no", time.Time{}); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("second answer: %s", loc)
	}
	if k.state(refOne, levers) != "approved" || r.s.Store.Refused(kidA, "page", "games.example", levers) != "" {
		t.Fatal("the late no was kept")
	}

	k.ask(refTwo, cups)
	id = k.requestID()
	if loc := k.answer(dad, id, "no", time.Time{}); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("first answer: %s", loc)
	}
	if loc := k.answer(mum, id, "page", end); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("second answer: %s", loc)
	}
	if st := decodeState(t, r.do(req{path: "/v1/state", token: tokA})); len(st.Pages) != 1 || st.Pages[0].Ref != refOne {
		t.Fatalf("the late yes started a pass: %+v", st.Pages)
	}
	if k.state(refTwo, cups) != "declined" {
		t.Fatal("the no should stand")
	}

	// A parent who walked away: the session ends after 10 minutes and an old form changes nothing.
	k.ask(refThree, "/maths/fractions")
	id = k.requestID()
	csrf := mum.csrf()
	r.now = r.now.Add(11 * time.Minute)
	v := url.Values{"csrf": {csrf}, "a": {"0"}, "id": {id}, "answer": {"page"}, "lang": {"en"}, "until": {strconv.FormatInt(siteEnd(r.now).UnixMilli(), 10)}}
	if loc := mum.send("POST", "/parent/request", v, self).Header().Get("Location"); strings.Contains(loc, "req_done") {
		t.Fatalf("an expired session answered: %s", loc)
	}
	if len(r.s.Store.Requests(kidA)) != 1 || k.state(refThree, "/maths/fractions") != "pending" {
		t.Fatal("the request should still wait")
	}
}

// P2-418: "No" and "End now" hold until tomorrow, also after the agent restarts, without writing the site, page
// or video to disk; a page request and its address are never written at all.
func TestRequestRefusalLastsTheDay(t *testing.T) {
	r := newRig(t) // Tuesday 15:00
	path := filepath.Join(t.TempDir(), "store.json")
	now := func() time.Time { return r.now }
	st, err := store.Open(path, now)
	if err != nil {
		t.Fatal(err)
	}
	r.s.Store = st
	if err := r.s.update(func(c *core.Config) error {
		c.Accounts[0].Block = append(c.Accounts[0].Block, "games.example")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	k := &pageKit{t: t, r: r, b: &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}}
	k.b.login("2468")
	site := `{"kind":"site","domain":"maths.example"}`

	k.post(tokA, "/v1/request", site)
	if loc := k.answer(k.b, k.requestID(), "no", time.Time{}); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("no: %s", loc)
	}
	k.ask(refOne, levers)
	if loc := k.answer(k.b, k.requestID(), "no", time.Time{}); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("no to a page: %s", loc)
	}
	k.ask(refTwo, cups) // waiting when the agent stops
	if m := k.post(tokA, "/v1/request", site); m["refused"] != "declined" {
		t.Fatalf("same day: %v", m)
	}
	if s, _ := k.post(tokA, "/v1/request-state", site)["state"].(string); s != "declined" {
		t.Fatalf("state: %s", s)
	}
	// The file has the refusals as salted hashes only, and no page request at all. (Pending site requests are
	// kept on disk as before, so this is checked before any other request is made.)
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"maths.example", levers, cups, refOne, refTwo, `"page"`} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("the file names %q", leak)
		}
	}
	if m := k.post(tokB, "/v1/request", site); m["ok"] != true {
		t.Fatalf("Luka was refused for Ana's site: %v", m)
	}
	if m := k.post(tokA, "/v1/request", `{"kind":"site","domain":"reading.example"}`); m["ok"] != true {
		t.Fatalf("an unrelated site: %v", m)
	}
	if m := k.post(tokA, "/v1/request", `{"kind":"site","domain":"maths.example","page":{"ref":"`+refThree+`","path":"/fractions"}}`); m["refused"] != "declined" {
		t.Fatalf("a page of a refused site: %v", m)
	}
	if m := k.post(tokA, "/v1/request", `{"kind":"site","domain":"games.example"}`); m["ok"] != true {
		t.Fatalf("a refused page must leave its site free: %v", m)
	}

	// The agent restarts: a new store from the same file, a new server with nothing in memory.
	st2, err := store.Open(path, now)
	if err != nil {
		t.Fatal(err)
	}
	old := r.s
	r.s = &Server{Port: old.Port, Bands: old.Bands, Store: st2, Lock: old.Lock, Now: old.Now, Apps: old.Apps,
		ParentAccount: old.ParentAccount,
		Config: old.Config, Save: old.Save, Browsers: old.Browsers, LocalAccounts: old.LocalAccounts}
	if m := k.post(tokA, "/v1/request", site); m["refused"] != "declined" {
		t.Fatalf("after a restart: %v", m)
	}
	if m := k.ask(refOne, levers); m["refused"] != "declined" {
		t.Fatalf("a page after a restart: %v", m)
	}
	for _, q := range st2.Requests(kidA) {
		if q.PageOnce {
			t.Fatalf("a page request survived the restart: %+v", q)
		}
	}
	if k.state(refTwo, cups) != "none" {
		t.Fatal("the dropped page request can be asked again")
	}

	// The next day the child may ask again, and yesterday's refusals leave the file.
	r.now = time.Date(2026, 11, 4, 8, 0, 0, 0, time.Local)
	if m := k.post(tokA, "/v1/request", site); m["ok"] != true {
		t.Fatalf("the next day: %v", m)
	}
	if m := k.ask(refOne, levers); m["ok"] != true {
		t.Fatalf("the page the next day: %v", m)
	}
	if err := st2.Save(); err != nil {
		t.Fatal(err)
	}
	if raw, _ = os.ReadFile(path); strings.Contains(string(raw), `"refusals"`) {
		t.Fatal("yesterday's refusals stay in the file")
	}
}

// P2-418: while an adult uses the child's profile in parent mode, no page opens and no page grant is
// listed; the pass waits for the child.
func TestPageOpenNotInParentMode(t *testing.T) {
	k := newPageKit(t)
	r := k.r
	k.ask(refOne, levers)
	k.b.login("2468")
	if loc := k.answer(k.b, k.requestID(), "page", siteEnd(r.now)); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("page once: %s", loc)
	}
	user := Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, true }}
	k.b.login("2468")
	k.b.send("POST", "/parent/access", url.Values{"csrf": {k.b.csrf()}, "a": {"0"}, "mode": {"parent"}, "idle": {"10"}}, base)
	if r.s.state(r.cfg, 0).Access.Mode != "parent" {
		t.Fatal("parent mode did not start")
	}
	for _, path := range []string{"/v1/page-open", "/v1/request-state"} {
		body := `{"ref":"` + refOne + `"}`
		if path == "/v1/request-state" {
			body = pageBody(refOne, levers)
		}
		if w := r.do(req{method: "POST", path: path, token: tokA, body: body}); w.Code != http.StatusForbidden {
			t.Fatalf("%s in parent mode: %d", path, w.Code)
		}
	}
	if st := r.s.state(r.cfg, 0); len(st.Pages) != 1 || st.Pages[0].Used {
		t.Fatalf("the pass should wait unused: %+v", st.Pages)
	}
}
