package api

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// P2-416: adult access ends when someone else sits at the computer, a restarted
// service starts in Child mode, and a page from before the handoff stays signed out.
func TestAdultAccessEndsWhenTheUserChanges(t *testing.T) {
	r := newRig(t)
	fresh := func() Console { return Console{ID: 1, SID: kidA, Logon: 7, Last: r.now} }
	user := fresh()
	read := func() (Console, bool) { return user, true }
	r.s.Access = &AccessGate{Read: read}
	mode := func(tok string) string { return decodeState(t, r.do(req{path: "/v1/state", token: tok})).Access.Mode }
	begin := func(m string) {
		t.Helper()
		user = fresh()
		if !r.s.Access.change(r.cfg, 0, m, r.now) || mode(tokA) != m {
			t.Fatal("could not start", m)
		}
	}
	for _, c := range []struct {
		name string
		edit func()
	}{
		{"another Windows account", func() { user.SID = kidB }},
		{"another console session", func() { user.ID = 2 }},
		{"a new sign-in", func() { user.Logon++ }},
	} {
		for _, m := range []string{"parent", "together"} {
			begin(m)
			c.edit()
			if got := mode(tokA); got != "child" {
				t.Fatalf("%s during %s mode left %s", c.name, m, got)
			}
			if mode(tokB) != "child" {
				t.Fatalf("%s: the other account gained %s", c.name, m)
			}
			user = fresh()
			if got := mode(tokA); got != "child" {
				t.Fatalf("%s: switching back restored %s", c.name, got)
			}
		}
	}
	// Every browser of the account asks with the same token: one answer for all,
	// and Return to Child from any of them ends it everywhere.
	begin("parent")
	if mode(tokA) != "parent" || mode(tokA) != "parent" {
		t.Fatal("second browser")
	}
	if r.do(req{path: "/v1/child", method: "POST", token: tokA, body: "{}"}).Code != 200 || mode(tokA) != "child" {
		t.Fatal("return from the other browser")
	}
	// A service restart forgets the grant, even with the same adult at the keyboard.
	begin("parent")
	r.s.Access = &AccessGate{Read: read}
	if mode(tokA) != "child" {
		t.Fatal("restart kept adult access")
	}
	// A parent page opened before the handoff cannot sign back in through Check again.
	checks := 0
	r.s.Recheck = func() { checks++ }
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	old := b.csrf()
	user = fresh()
	b.send("POST", "/parent/access", url.Values{"csrf": {old}, "a": {"0"}, "mode": {"parent"}, "idle": {"10"}}, base)
	if mode(tokA) != "parent" || len(r.s.sessions) != 0 {
		t.Fatal("handoff did not sign the panel out")
	}
	res := b.send("POST", "/parent/recheck", url.Values{"csrf": {old}, "a": {"0"}}, base)
	if checks != 0 || strings.Contains(res.Header().Get("Location"), "rechecked") {
		t.Fatal("an old page ran Check again")
	}
	res = b.send("POST", "/parent/access", url.Values{"csrf": {old}, "a": {"0"}, "mode": {"together"}, "idle": {"10"}}, base)
	if mode(tokA) != "parent" || len(r.s.sessions) != 0 {
		t.Fatal("an old page changed the mode")
	}
}
