package api

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// G11 (P2-416): a site the child asks for can open for a while instead of forever. The button names the exact
// end, the time is one hour at most and never past midnight, it covers that profile only, the saved lists never
// change, the parent can end it at once, and a parent block still wins. P2-418: the grant travels apart from the
// saved lists (st.Sites), which are all an extension may cache, and bedtime still wins at the decision.
func TestSiteForAWhile(t *testing.T) {
	r := newRig(t)
	at := func(h, m, s int) time.Time { return time.Date(2026, 11, 3, h, m, s, 0, time.Local) }
	// P2-418: open for a while means listed under "sites" with the time left, never in the saved allow list.
	// (Before P2-418 this read the allow list, into which the agent folded the grant.)
	allowed := func(tok, site string) bool {
		t.Helper()
		st := decodeState(t, r.do(req{path: "/v1/state", token: tok}))
		if containsStr(st.Allow, site) {
			t.Fatalf("%s was folded into the allow list an extension may cache: %v", site, st.Allow)
		}
		for _, g := range st.Sites {
			if g.Site == site {
				if g.RemainingMS <= 0 || g.RemainingMS > siteFor.Milliseconds() {
					t.Fatalf("%s: time left %d ms", site, g.RemainingMS)
				}
				return true
			}
		}
		return false
	}
	ask := func(site string) string {
		t.Helper()
		if w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"site","domain":"` + site + `"}`}); w.Code != http.StatusOK {
			t.Fatalf("request: %d %s", w.Code, w.Body)
		}
		for _, q := range r.s.Store.Requests(kidA) {
			if q.Domain == site {
				return q.ID
			}
		}
		t.Fatalf("no request for %s", site)
		return ""
	}
	childSees := func(site string) string {
		t.Helper()
		w := r.do(req{method: "POST", path: "/v1/request-state", token: tokA, body: `{"kind":"site","domain":"` + site + `"}`})
		if w.Code != http.StatusOK {
			t.Fatalf("request-state: %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	page := func() string {
		t.Helper()
		b.login("2468") // the clock moves in this test; the parent page signs itself out after 10 idle minutes
		return b.send("GET", "/parent?lang=en&a=0&sec=requests", nil, self).Body.String()
	}
	answer := func(id, ans, until string) string {
		t.Helper()
		v := url.Values{"csrf": {b.csrf()}, "a": {"0"}, "id": {id}, "answer": {ans}, "lang": {"en"}}
		if until != "" {
			v.Set("until", until)
		}
		return b.send("POST", "/parent/request", v, self).Header().Get("Location")
	}
	ms := func(t time.Time) string { return strconv.FormatInt(t.UnixMilli(), 10) }
	saved := func() core.Account { return r.s.Config().Accounts[0] }

	// The offer: the exact end, first and primary; "permanently" stays possible but secondary.
	r.now = at(15, 0, 20)
	id := ask("homework.example")
	p := page()
	hour := strings.Index(p, `<button type="submit" class="btn" name="answer" value="hour">Allow the whole site until 16:00</button>`)
	perm := strings.Index(p, `<button type="submit" class="btn ghost" name="answer" value="allow">Allow this site permanently</button>`)
	if hour < 0 || perm < hour || !strings.Contains(p, `name="until" value="`+ms(at(16, 0, 0))+`"`) {
		t.Fatalf("the offer: hour %d, permanent %d\n%s", hour, perm, p)
	}

	// The page sat open for 10 minutes: the grant still ends at 16:00, as the button said.
	r.now = at(15, 10, 0)
	page()
	if loc := answer(id, "hour", ms(at(16, 0, 0))); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("hour: %s", loc)
	}
	if !allowed(tokA, "homework.example") || allowed(tokB, "homework.example") {
		t.Fatal("the site should open for Ana only")
	}
	if a := saved(); containsStr(a.Allow, "homework.example") || containsStr(a.Block, "homework.example") {
		t.Fatalf("the saved lists changed: allow %v, block %v", a.Allow, a.Block)
	}
	if len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatal("the request should be answered")
	}
	if loc := answer(id, "hour", ms(at(16, 0, 0))); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("a second press on the same request: %s", loc)
	}
	if s := childSees("homework.example"); !strings.Contains(s, `"none"`) {
		t.Fatalf("an allowed site needs no message on the block page: %s", s)
	}
	p = page()
	if !strings.Contains(p, "Ana can open all of homework.example until 16:00.") || !strings.Contains(p, `value="revoke-site" aria-describedby="site-pass-0">End now</button>`) {
		t.Fatalf("the parent page should list the open site:\n%s", p)
	}

	// The time ends by itself.
	r.now = at(15, 59, 59)
	if !allowed(tokA, "homework.example") {
		t.Fatal("still open at 15:59:59")
	}
	r.now = at(16, 0, 0)
	if allowed(tokA, "homework.example") {
		t.Fatal("closed at 16:00")
	}
	if p = page(); strings.Contains(p, "can open all of homework.example") {
		t.Fatal("an ended site should leave the list")
	}
	if s := childSees("homework.example"); !strings.Contains(s, `"none"`) {
		t.Fatalf("after the time the child may ask again: %s", s)
	}

	// The parent ends it early; the child's page says so; a second "End now" finds nothing to end.
	id = ask("homework.example")
	page()
	if loc := answer(id, "hour", ms(siteEnd(r.now))); !strings.Contains(loc, "ok=req_done") || !allowed(tokA, "homework.example") {
		t.Fatalf("hour again: %s", loc)
	}
	if loc := answer("homework.example", "revoke-site", ""); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("end now: %s", loc)
	}
	if allowed(tokA, "homework.example") {
		t.Fatal("ended early")
	}
	if s := childSees("homework.example"); !strings.Contains(s, `"revoked"`) {
		t.Fatalf("the block page should say the parent ended it: %s", s)
	}
	if loc := answer("homework.example", "revoke-site", ""); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("nothing left to end: %s", loc)
	}

	// An out-of-date or missing end changes nothing; a forged longer end is cut to the rule.
	id = ask("maths.example")
	page()
	for _, until := range []string{ms(r.now.Add(-time.Minute)), "", "soon"} {
		if loc := answer(id, "hour", until); !strings.Contains(loc, "err=stale") || allowed(tokA, "maths.example") {
			t.Fatalf("until %q: %s", until, loc)
		}
	}
	if len(r.s.Store.Requests(kidA)) != 1 {
		t.Fatal("a refused answer should leave the request waiting")
	}
	if loc := answer(id, "hour", ms(r.now.Add(5*time.Hour))); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("forged end: %s", loc)
	}
	if open := r.s.openSites(saved(), r.now); len(open) != 1 || !open[0].Until.Equal(siteEnd(r.now)) {
		t.Fatalf("a forged end should be cut to %v: %+v", siteEnd(r.now), open)
	}

	// A site the parent blocks while its time runs closes at once, and leaves the list.
	if err := r.s.update(func(c *core.Config) error {
		c.Accounts[0].Block = append(c.Accounts[0].Block, "maths.example")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if allowed(tokA, "maths.example") {
		t.Fatal("a parent block should win over an open site")
	}
	if p = page(); strings.Contains(p, "can open all of maths.example") {
		t.Fatal("a blocked site should not be listed as open")
	}

	// A site on the parent's own block list can open for a while too: the agent lists it under "sites" for that
	// time only, the block list it serves (and the saved one) keeps it, and it is blocked again at the end or on
	// "End now". Before P2-418 the served lists themselves changed for the time: allow on, block off.
	if err := r.s.update(func(c *core.Config) error {
		c.Accounts[0].Block = append(c.Accounts[0].Block, "games.example")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	lists := func(tok string) (allow, block bool) {
		t.Helper()
		st := decodeState(t, r.do(req{path: "/v1/state", token: tok}))
		return containsStr(st.Allow, "games.example"), containsStr(st.Block, "games.example")
	}
	grant := func() {
		t.Helper()
		id := ask("games.example")
		if p := page(); !strings.Contains(p, `<button type="submit" class="btn" name="answer" value="hour">Allow the whole site until `+siteEnd(r.now).Format("15:04")+`</button>`) {
			t.Fatalf("a blocked site should be offered a while first:\n%s", p)
		}
		if loc := answer(id, "hour", ms(siteEnd(r.now))); !strings.Contains(loc, "ok=req_done") {
			t.Fatalf("hour on a blocked site: %s", loc)
		}
		if allow, block := lists(tokA); allow || !block || !allowed(tokA, "games.example") {
			t.Fatalf("for the time the site should be open through the grant, with the lists unchanged: allow %v, block %v", allow, block)
		}
		if a := saved(); !containsStr(a.Block, "games.example") || containsStr(a.Allow, "games.example") {
			t.Fatalf("the saved lists should keep the block: allow %v, block %v", a.Allow, a.Block)
		}
	}
	closed := func(when string) {
		t.Helper()
		if allow, block := lists(tokA); allow || !block || allowed(tokA, "games.example") {
			t.Fatalf("%s the site should be blocked again: allow %v, block %v", when, allow, block)
		}
	}
	// P2-418: the natural end lets the child ask again; "End now" holds until tomorrow. (Before P2-418 this ended
	// the first grant with "End now" and granted the same site again a minute later.)
	grant()
	r.now = siteEnd(r.now)
	closed("at the end")
	r.now = r.now.Add(time.Minute)
	grant()
	if loc := answer("games.example", "revoke-site", ""); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("end now: %s", loc)
	}
	closed("after End now")
	if w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"site","domain":"games.example"}`}); !strings.Contains(w.Body.String(), `"refused":"revoked"`) || len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatalf("an ended site came back the same day: %s", w.Body)
	}
	if !strings.Contains(childSees("games.example"), `"revoked"`) {
		t.Fatalf("the block page should say the parent ended it: %s", childSees("games.example"))
	}

	// Late in the evening the time stops at midnight. P2-418: Ana's bedtime (20:00) wins at the decision, so the
	// request waits; with a later bedtime the same request opens the site until midnight, not past it.
	r.now = at(23, 30, 0)
	id = ask("reading.example")
	if p = page(); !strings.Contains(p, ">Allow the whole site until 00:00</button>") {
		t.Fatalf("the midnight end:\n%s", p)
	}
	if loc := answer(id, "hour", ms(at(24, 0, 0))); !strings.Contains(loc, "err=req_wait_site_bed") || allowed(tokA, "reading.example") || len(r.s.Store.Requests(kidA)) != 1 {
		t.Fatalf("bedtime should win and keep the request: %s", loc)
	}
	r.setSettings(0, func(s *core.Settings) { s.Bedtime = core.Bedtime{Start: "00:00", End: "00:00"} })
	page()
	if loc := answer(id, "hour", ms(at(24, 0, 0))); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("hour at 23:30: %s", loc)
	}
	r.now = at(23, 59, 59)
	if !allowed(tokA, "reading.example") {
		t.Fatal("open until midnight")
	}
	r.now = at(24, 0, 0)
	if allowed(tokA, "reading.example") {
		t.Fatal("closed at midnight")
	}
}

func TestSiteEnd(t *testing.T) {
	for _, c := range []struct{ now, want string }{
		{"15:00:00", "16:00:00"},
		{"15:00:59", "16:00:00"}, // rounded down to the minute the button shows
		{"22:59:30", "23:59:00"},
		{"23:00:00", "24:00:00"},
		{"23:30:00", "24:00:00"},
		{"23:59:59", "24:00:00"},
	} {
		now, _ := time.ParseInLocation("2006-01-02 15:04:05", "2026-11-03 "+c.now, time.Local)
		want := time.Date(2026, 11, 3, 0, 0, 0, 0, time.Local)
		var h, m, s int
		if _, err := fmt.Sscanf(c.want, "%d:%d:%d", &h, &m, &s); err != nil {
			t.Fatal(err)
		}
		want = want.Add(time.Duration(h)*time.Hour + time.Duration(m)*time.Minute + time.Duration(s)*time.Second)
		if got := siteEnd(now); !got.Equal(want) || got.Sub(now) > siteFor {
			t.Fatalf("siteEnd(%s) = %v, want %v", c.now, got, want)
		}
	}
}
