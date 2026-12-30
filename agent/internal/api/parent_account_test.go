package api

import (
	"net/http"
	"net/url"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
)

func TestParentAccountIsolation(t *testing.T) {
	r := newRig(t)
	identity := "first"
	r.s.ParentAccount = func(remote string, port int) string {
		if remote == "" || port != 47615 {
			t.Fatal("missing connection")
		}
		return identity
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	csrf := b.csrf()
	visible := func() bool { return csrfRe.Match(b.send("GET", "/parent", nil, "").Body.Bytes()) }
	for _, other := range []string{"second", "", "first/new-logon"} {
		identity = other
		if visible() {
			t.Fatal("accepted a different or unknown connection owner")
		}
		b.send("POST", "/parent/news", url.Values{"csrf": {csrf}, "news": {"on"}}, base)
		if r.saves != 0 {
			t.Fatal("different account wrote settings")
		}
	}
	identity = "first"
	if b.csrf() != csrf {
		t.Fatal("original login was disturbed")
	}
	b.send("POST", "/parent/logout", url.Values{"csrf": {csrf}}, base)
	if visible() {
		t.Fatal("sign-out failed")
	}
	r.s.ParentAccount = nil
	if w := b.login("2468"); w.Code != http.StatusForbidden || b.cookies[sessionCookie] != nil {
		t.Fatal("missing OS implementation allowed sign-in")
	}
}
func TestParentCookieRotationAndReset(t *testing.T) {
	r := newRig(t)
	a := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	a.login("2468")
	b.login("2468")
	old := a.cookies[sessionCookie]
	a.send("POST", "/parent/pin", url.Values{"csrf": {a.csrf()}, "pinNow": {"2468"}, "pinNew": {"97531"}, "pinAgain": {"97531"}}, base)
	if a.cookies[sessionCookie] == nil || a.cookies[sessionCookie].Value == old.Value {
		t.Fatal("cookie not rotated")
	}
	a.csrf()
	denied := func(client *browser) {
		t.Helper()
		if csrfRe.Match(client.send("GET", "/parent", nil, "").Body.Bytes()) {
			t.Fatal("stale access")
		}
	}
	denied(b)
	b.cookies[sessionCookie] = old
	denied(b)
	// A trusted external reset can choose the same digits with a fresh salt.
	r.cfg.Pin, _ = core.HashPin("97531")
	denied(a)
	a.login("97531")
	a.csrf()
	r.now = r.now.Add(10 * time.Minute)
	denied(a)
	a.login("97531")
	a.csrf()
	a.r = newRig(t)
	a.r.cfg.Pin = r.cfg.Pin
	denied(a)
}
