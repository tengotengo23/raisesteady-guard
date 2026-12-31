package api

import (
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// P2-418 step 7: the rules an approval from a second screen would have to keep, checked against the request
// list that exists today, on this computer only. There is no phone pairing, household identity or relay, so
// nothing here shows that a phone could be trusted with these decisions.
func TestApprovalRulesOnThisComputer(t *testing.T) {
	r := newRig(t) // Tuesday 15:00; account 0 is 6-8 with bedtime 20:00
	path := filepath.Join(t.TempDir(), "store.json")
	now := func() time.Time { return r.now }
	st, err := store.Open(path, now)
	if err != nil {
		t.Fatal(err)
	}
	r.s.Store = st
	adult := func() *browser {
		b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
		b.login("2468")
		return b
	}
	mum, dad := adult(), adult()
	ask := func(token, body string) string {
		t.Helper()
		r.now = r.now.Add(time.Minute)
		if w := r.do(req{method: "POST", path: "/v1/request", token: token, body: body}); w.Code != 200 {
			t.Fatalf("ask: %d %s", w.Code, w.Body)
		}
		sid := kidA
		if token == tokB {
			sid = kidB
		}
		qs := r.s.Store.Requests(sid)
		if len(qs) == 0 {
			t.Fatal("nothing waiting")
		}
		return qs[len(qs)-1].ID
	}
	form := func(b *browser, account, id, answer string) url.Values {
		return url.Values{"csrf": {b.csrf()}, "a": {account}, "id": {id}, "answer": {answer}, "lang": {"en"}}
	}
	send := func(b *browser, v url.Values) string {
		return b.send("POST", "/parent/request", v, self).Header().Get("Location")
	}
	want := func(step, got, part string) {
		t.Helper()
		if !strings.Contains(got, part) {
			t.Fatalf("%s: %q, want %q", step, got, part)
		}
	}
	extra := func() int { return r.s.Store.Today(kidA).ExtraMin }

	// Two adults, one request: the first answer counts, the second is told it has gone.
	id := ask(tokA, `{"kind":"time"}`)
	first, second := form(mum, "0", id, "15"), form(dad, "0", id, "30")
	want("first adult", send(mum, first), "ok=req_done")
	want("second adult", send(dad, second), "err=req_gone")
	// The same message sent again changes nothing.
	want("replay", send(mum, first), "err=req_gone")
	if extra() != 15 {
		t.Fatalf("extra time: %d", extra())
	}

	// A "no" on the computer beats an older "yes" that arrives later.
	id = ask(tokA, `{"kind":"time"}`)
	late := form(dad, "0", id, "30")
	want("newer decision", send(mum, form(mum, "0", id, "no")), "ok=req_done")
	want("older decision", send(dad, late), "err=req_gone")
	if extra() != 15 {
		t.Fatalf("a refused request gave time: %d", extra())
	}

	// One child's request cannot be answered as another's.
	id = ask(tokB, `{"kind":"time"}`)
	want("other child", send(mum, form(mum, "0", id, "15")), "err=req_gone")
	want("right child", send(mum, form(mum, "1", id, "no")), "ok=req_done")

	// An offer of time that has run out changes nothing, and the request keeps waiting.
	id = ask(tokA, `{"kind":"site","domain":"maths.example"}`)
	old := form(mum, "0", id, "hour")
	old.Set("until", strconv.FormatInt(r.now.Add(-time.Second).UnixMilli(), 10))
	want("expired offer", send(mum, old), "err=stale")

	// Bedtime set after the request was made wins over the answer.
	fresh := form(mum, "0", id, "hour")
	fresh.Set("until", strconv.FormatInt(r.now.Add(30*time.Minute).UnixMilli(), 10))
	before := r.cfg.Accounts[0].Settings.Bedtime
	if err := r.s.update(func(c *core.Config) error {
		c.Accounts[0].Settings.Bedtime.Start = "15:00"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := send(mum, fresh); strings.Contains(got, "ok=") {
		t.Fatalf("allowed at bedtime: %s", got)
	}
	if len(r.s.Store.Requests(kidA)) != 1 {
		t.Fatal("the request should still wait")
	}
	if err := r.s.update(func(c *core.Config) error { c.Accounts[0].Settings.Bedtime = before; return nil }); err != nil {
		t.Fatal(err)
	}

	// Signing out revokes that screen at once, even with a form it had already filled in.
	held := form(dad, "0", id, "allow")
	dad.send("POST", "/parent/logout", url.Values{"csrf": {dad.csrf()}, "lang": {"en"}}, self)
	if got := send(dad, held); strings.Contains(got, "ok=") {
		t.Fatalf("signed out, still allowed: %s", got)
	}
	if containsStr(r.cfg.Accounts[0].Allow, "maths.example") {
		t.Fatal("signed out, site allowed")
	}

	// After a restart the request is still waiting, and nothing held from before can answer it.
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	held = form(mum, "0", id, "allow")
	st2, err := store.Open(path, now)
	if err != nil {
		t.Fatal(err)
	}
	prev := r.s
	r.s = &Server{Port: prev.Port, Bands: prev.Bands, Store: st2, Lock: prev.Lock, Now: prev.Now, Apps: prev.Apps,
		ParentAccount: prev.ParentAccount,
		Config: prev.Config, Save: prev.Save, Browsers: prev.Browsers, LocalAccounts: prev.LocalAccounts}
	if got := send(mum, held); strings.Contains(got, "ok=") {
		t.Fatalf("answered with a session from before the restart: %s", got)
	}
	if qs := r.s.Store.Requests(kidA); len(qs) != 1 || qs[0].ID != id {
		t.Fatalf("after restart: %+v", qs)
	}
	after := adult()
	want("new session", send(after, form(after, "0", id, "allow")), "ok=req_done")
	if !containsStr(r.cfg.Accounts[0].Allow, "maths.example") {
		t.Fatal("not allowed")
	}
}
