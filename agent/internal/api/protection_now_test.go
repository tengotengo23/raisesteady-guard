package api

import (
	"net/url"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/update"
)

// P2-416: the parent's "Right now" card answers "Who is protected right now?" for the open
// account only, never turns green on policy alone and names one thing to do.

func nowRig(t *testing.T, rows ...BrowserStatus) (*rig, *browser) {
	t.Helper()
	r := newRig(t)
	r.s.Update = func() update.Status { return update.Status{Version: "0.9.0+abcd"} }
	r.s.Browsers = func() []BrowserStatus { return rows }
	b := newBrowser(t, r)
	if w := b.login("2468"); w.Code != 303 {
		t.Fatalf("login status %d", w.Code)
	}
	return r, b
}

// nowCard is the part of the page between the "Right now" heading and the day overview.
func nowCard(t *testing.T, page string) string {
	t.Helper()
	i, j := strings.Index(page, `id="now-h"`), strings.Index(page, `id="today-h"`)
	if i < 0 || j < i {
		t.Fatal("no Right now card before the day overview")
	}
	return page[i:j]
}

var (
	anaOK    = BrowserStatus{Name: "Google Chrome", SID: kidA, Account: "Ana", State: "active", AgoMin: 1, ExtensionVersion: "0.9.0", LastContact: "2026-11-03 14:59 +04:00"}
	lukaOld  = BrowserStatus{Name: "Firefox", SID: kidB, Account: "Luka", State: "active", AgoMin: 2, ExtensionVersion: "0.8.1", LastContact: "2026-11-03 14:58 +04:00"}
	allClear = "Guard is working in every browser it found for Ana"
)

func TestRightNowKeepsEachAccountsBrowsersApart(t *testing.T) {
	_, b := nowRig(t, anaOK, lukaOld, BrowserStatus{Name: "Opera", State: "closed"})
	ana := b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String()
	if strings.Contains(ana, "<span>Firefox") || strings.Contains(ana, "0.8.1") || strings.Contains(nowCard(t, ana), "Firefox") {
		t.Error("Ana's page shows Luka's browser")
	}
	if !strings.Contains(ana, "Opera") {
		t.Error("a browser Guard cannot protect concerns every account and must show on Ana's page")
	}
	luka := b.send("GET", "/parent?a=1&lang=en", nil, "").Body.String()
	card := nowCard(t, luka)
	if strings.Contains(luka, "Google Chrome") || strings.Contains(card, "is protected in every browser") {
		t.Error("Luka's page borrowed Ana's healthy Chrome")
	}
	// The outdated Firefox: named state, both versions, the steps and a way to look again.
	for _, want := range []string{`href="#fix-0"`, "How to fix Firefox", `id="fix-0"`, "Extension out of date", "0.8.1", "0.9.0",
		"Quit Firefox completely", `action="/parent/recheck"`, "extension seen 2 min ago"} {
		if !strings.Contains(luka, want) {
			t.Errorf("Luka's page lacks %q", want)
		}
	}
}

func TestRightNowNeverGreenOnPolicyAlone(t *testing.T) {
	for _, row := range []BrowserStatus{
		{Name: "Microsoft Edge", SID: kidA, State: "set"},
		{Name: "Microsoft Edge", SID: kidA, State: "waiting"},
		{Name: "Microsoft Edge", SID: kidA, State: "active", AgoMin: 1},
		{Name: "Microsoft Edge", SID: kidA, State: "set", AgoMin: 40, ExtensionVersion: "0.9.0", LastContact: "2026-11-03 14:20 +04:00"},
		{Name: "Microsoft Edge", SID: kidA, State: "active", AgoMin: 1, ExtensionVersion: "0.9.1"},
		{Name: "Opera", State: "closed"},
	} {
		_, b := nowRig(t, anaOK, row)
		card := nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String())
		if strings.Contains(card, allClear) || !strings.Contains(card, `href="#fix-1"`) {
			t.Errorf("%+v: want no all-clear and a link to its steps, got %s", row, card)
		}
	}
	_, b := nowRig(t)
	if card := nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String()); strings.Contains(card, allClear) ||
		!strings.Contains(card, "Guard has not found a browser for Ana yet") {
		t.Errorf("no browser must not read as protected: %s", card)
	}
	_, b = nowRig(t, BrowserStatus{Name: "Opera", State: "closed"})
	if card := nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String()); strings.Contains(card, allClear) ||
		strings.Contains(card, "has not found a browser") || !strings.Contains(card, "Guard found no browser it can protect for Ana") ||
		!strings.Contains(card, `href="#fix-0"`) {
		t.Errorf("only unsupported browsers must be named as such, with a repair: %s", card)
	}
	_, b = nowRig(t, anaOK)
	if card := nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String()); !strings.Contains(card, allClear) {
		t.Errorf("a reporting browser with the matching version is the all-clear: %s", card)
	}
}

func TestRightNowModeTimeBoundaryAndOneAction(t *testing.T) {
	r, b := nowRig(t, anaOK)
	r.cfg.Accounts[0].Settings.BrowseMin, r.cfg.Accounts[0].Settings.VideoMin = 90, 30
	r.cfg.Accounts[0].Settings.Weekend.On = false
	r.cfg.Accounts[0].Settings.Homework.On = false
	r.cfg.Accounts[0].Settings.PauseUntil = ""
	r.cfg.Accounts[0].Settings.Bedtime = core.Bedtime{Start: "20:30", End: "07:00"}
	r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","extensionVersion":"0.9.0","browseSec":60}`})
	if w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"site","domain":"science.example"}`}); w.Code != 200 {
		t.Fatalf("request status %d", w.Code)
	}
	// Without a way to tell who is at the keyboard (Linux), the card says adult modes are not offered.
	if !strings.Contains(nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String()), "Here Guard always stays in Child mode") {
		t.Fatal("no word on why adult modes are missing")
	}
	user := Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, true }}
	b.login("2468")
	card := nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String())
	if strings.Contains(card, "Here Guard always stays in Child mode") {
		t.Fatal("Windows card claims adult modes are missing")
	}
	for _, want := range []string{"Child mode", "Browsing: 89 min left", "Video: 30 min left", "Bedtime starts at 20:30",
		"Requests waiting: 1", `href="#requests-h"`, "Answer requests"} {
		if !strings.Contains(card, want) {
			t.Errorf("child mode card lacks %q: %s", want, card)
		}
	}
	b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"parent"}, "idle": {"10"}}, base)
	b.login("2468")
	for _, lang := range []string{"en", "ka", "ru"} {
		page := b.send("GET", "/parent?a=0&lang="+lang, nil, "").Body.String()
		card := nowCard(t, page)
		if strings.Contains(page, "%!") || !strings.Contains(card, T(lang, "now_back")) || !strings.Contains(card, `name="mode" value="child"`) || !strings.Contains(card, `name="idle" value="10"`) ||
			strings.Count(card, `class="btn"`) != 1 || !strings.Contains(card, tf(lang, "now_parent", 10)) {
			t.Errorf("%s: parent mode needs its minutes and one primary Return to Child: %s", lang, card)
		}
	}
	if w := b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"child"}, "idle": {"10"}}, base); w.Code != 303 ||
		r.s.state(r.cfg, 0).Access.Mode != "child" {
		t.Fatal("Return to Child must end adult access at once")
	}
	// Together mode ends on the same idle rule and one-hour cap, so the line on how it ends names no single mode.
	// Return to Child signed the parent out: sign in again first.
	b.login("2468")
	b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"together"}, "idle": {"10"}}, base)
	b.login("2468")
	for _, lang := range []string{"en", "ka", "ru"} {
		card := nowCard(t, b.send("GET", "/parent?a=0&lang="+lang, nil, "").Body.String())
		parentName := strings.Split(T(lang, "now_parent"), " · ")[0]
		if !strings.Contains(card, tf(lang, "now_together", 10)) || !strings.Contains(card, tf(lang, "now_idle", 10)) ||
			strings.Contains(tf(lang, "now_idle", 10), parentName) {
			t.Errorf("%s: Together mode needs its minutes and a line on how it ends that does not say %q: %s", lang, parentName, card)
		}
	}
}

func TestRecheckLooksAgainOnlyForTheParent(t *testing.T) {
	r, b := nowRig(t)
	fixed, calls := false, 0
	r.s.Recheck = func() { calls++; fixed = true }
	r.s.Browsers = func() []BrowserStatus {
		row := anaOK
		if !fixed {
			row.ExtensionVersion = "0.8.1"
		}
		return []BrowserStatus{row}
	}
	stranger := newBrowser(t, r)
	stranger.send("POST", "/parent/recheck", url.Values{"csrf": {strings.Repeat("0", 64)}, "a": {"0"}}, base)
	b.send("POST", "/parent/recheck", url.Values{"csrf": {strings.Repeat("0", 64)}, "a": {"0"}}, base)
	if calls != 0 {
		t.Fatal("recheck without a parent session and its CSRF token")
	}
	if card := nowCard(t, b.send("GET", "/parent?a=0&lang=en", nil, "").Body.String()); strings.Contains(card, allClear) {
		t.Fatal("an outdated extension read as protected")
	}
	w := b.send("POST", "/parent/recheck", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "lang": {"en"}}, base)
	loc := w.Header().Get("Location")
	if w.Code != 303 || calls != 1 || !strings.Contains(loc, "ok=rechecked") || !strings.HasSuffix(loc, "#now-h") {
		t.Fatalf("recheck answer %d %q after %d calls", w.Code, loc, calls)
	}
	card := nowCard(t, b.send("GET", loc, nil, "").Body.String())
	if !strings.Contains(card, allClear) || !strings.Contains(card, "Guard looked again at 15:00") {
		t.Errorf("the page must show what Guard found when it looked again: %s", card)
	}
}

func TestBrowserKindsNameTheProblemAndTheSteps(t *testing.T) {
	for _, tt := range []struct {
		b          BrowserStatus
		kind, step string
	}{
		{BrowserStatus{Name: "Google Chrome", State: "active", AgoMin: 1, ExtensionVersion: "0.9.0"}, "ok", ""},
		{BrowserStatus{Name: "Google Chrome", State: "unverified", AgoMin: 1, ExtensionVersion: "0.9.0"}, "unverified", "Guard retries every five minutes"},
		{BrowserStatus{Name: "Google Chrome", State: "active", AgoMin: 1, ExtensionVersion: "0.8.1"}, "outdated", "Quit Google Chrome completely"},
		{BrowserStatus{Name: "Brave", State: "active", AgoMin: 1, ExtensionVersion: "0.10.0"}, "mismatch", "update line"},
		{BrowserStatus{Name: "Firefox", State: "active", AgoMin: 1}, "unknown", "Quit Firefox completely"},
		{BrowserStatus{Name: "Microsoft Edge", State: "set"}, "missing", "edge://policy"},
		{BrowserStatus{Name: "Firefox", State: "set"}, "missing", "about:policies"},
		{BrowserStatus{Name: "Brave", State: "set", AgoMin: 30, ExtensionVersion: "0.9.0", LastContact: "x"}, "stale", "open it"},
		{BrowserStatus{Name: "Google Chrome", State: "waiting"}, "waiting", "sign out"},
		{BrowserStatus{Name: "Opera", State: "closed"}, "unsupported", "Guard closes Opera"},
	} {
		v, ok := browserRow(tt.b, "0.9.0", "en")
		steps := strings.Join(v.Fix, " ")
		if !ok || v.Kind != tt.kind || (tt.step == "") != (len(v.Fix) == 0) || !strings.Contains(steps, tt.step) || v.Label == "" {
			t.Errorf("%+v = kind %q label %q steps %q; want %q with %q", tt.b, v.Kind, v.Label, steps, tt.kind, tt.step)
		}
		for _, lang := range []string{"ka", "ru"} {
			w, _ := browserRow(tt.b, "0.9.0", lang)
			if w.Label == v.Label || strings.Contains(w.Label+strings.Join(w.Fix, " "), "%!") {
				t.Errorf("%s %s: untranslated or broken %q", lang, tt.kind, w.Label)
			}
		}
	}
	if newerThan("0.10.0", "0.9.0") != 1 || newerThan("0.8.1", "0.9.0") != -1 || newerThan("0.9.0", "0.9.0") != 0 || newerThan("0.9.x", "0.9.0") != 2 {
		t.Error("version order")
	}
}

// Every new string reads in all three languages, and the placeholders match English (P2-416).
func TestRightNowStringsInEveryLanguage(t *testing.T) {
	for k, v := range nowStrs {
		for _, l := range []string{"en", "ka", "ru"} {
			if strings.TrimSpace(v[l]) == "" {
				t.Errorf("%s has no %s text", k, l)
			}
			for _, verb := range []string{"%s", "%d"} {
				if strings.Count(v[l], verb) != strings.Count(v["en"], verb) {
					t.Errorf("%s %s: %s count differs from English", k, l, verb)
				}
			}
		}
		if T("ka", k) != v["ka"] {
			t.Errorf("%s is not merged into the page strings", k)
		}
	}
}
