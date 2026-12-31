package api

import (
	"net/http"
	"net/url"
	"strings"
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

// The right PIN from a connection that Guard cannot place is refused in words that say so, in the
// language of the form. "This form is out of date" sent parents round in circles.
func TestParentUnknownAccountSaysSo(t *testing.T) {
	r := newRig(t)
	r.s.ParentAccount = func(string, int) string { return "" }
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	for _, lang := range Langs {
		w := b.send("POST", "/parent/login", url.Values{"pin": {"2468"}, "lang": {lang.Code}}, base)
		if body := strings.TrimSpace(w.Body.String()); w.Code != http.StatusForbidden || body != T(lang.Code, "no_account") || body == T(lang.Code, "stale") {
			t.Errorf("%s: %d %q", lang.Code, w.Code, body)
		}
	}
	if b.cookies[sessionCookie] != nil {
		t.Fatal("signed in without a known account")
	}
	// A wrong PIN still says that the PIN is wrong.
	if loc := b.login("1357").Header().Get("Location"); !strings.Contains(loc, "err=wrong_pin") {
		t.Fatal(loc)
	}
}

// A form that was open while the sign-in ended must not look as if it had been saved.
func TestParentSignedOutInTheMeantime(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	csrf := b.csrf()
	r.now = r.now.Add(10 * time.Minute) // the sign-in has ended
	for _, path := range []string{"save", "pause", "news", "accounts", "pin", "request", "apps", "tutor", "access", "recheck", "words", "policy", "lesson", "defaults"} {
		w := b.send("POST", "/parent/"+path, url.Values{"csrf": {csrf}, "lang": {"en"}, "news": {"on"}}, base)
		loc := w.Header().Get("Location")
		if w.Code != http.StatusSeeOther || !strings.Contains(loc, "err=signed_out") || r.saves != 0 {
			t.Fatalf("%s: %d %q saves=%d", path, w.Code, loc, r.saves)
		}
		if page := b.send("GET", loc, nil, "").Body.String(); !strings.Contains(page, T("en", "signed_out")) || !strings.Contains(page, `action="/parent/login"`) {
			t.Fatalf("%s: the sign-in page does not say it", path)
		}
	}
	// Signing out once more is no news.
	if loc := b.send("POST", "/parent/logout", url.Values{"csrf": {csrf}, "lang": {"en"}}, base).Header().Get("Location"); strings.Contains(loc, "err=") {
		t.Fatal(loc)
	}
	// A forged or old form of a live sign-in keeps its own answer.
	b.login("2468")
	if loc := b.send("POST", "/parent/news", url.Values{"csrf": {"wrong"}}, base).Header().Get("Location"); !strings.Contains(loc, "err=stale") || r.saves != 0 {
		t.Fatal(loc)
	}
}
