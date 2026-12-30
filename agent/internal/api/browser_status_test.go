package api

import (
	"html"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/update"
)

func TestUsageReportsInstalledVersionPerBrowserAndAccount(t *testing.T) {
	r := newRig(t)
	post := func(token, body string) {
		t.Helper()
		decodeState(t, r.do(req{method: "POST", path: "/v1/usage", token: token, body: body}))
	}
	post(tokA, `{"browser":"chrome","extensionVersion":"0.5.0","browseSec":9}`)
	post(tokB, `{"browser":"chrome","extensionVersion":"0.4.3"}`)
	post(tokA, `{"browser":"firefox","extensionVersion":"0.3.2.1"}`)
	check := func(sid, browser, version string) {
		t.Helper()
		c, ok := r.s.Store.LastContact(sid, browser)
		if !ok || c.ExtensionVersion != version || !c.At.Equal(r.now) {
			t.Fatalf("contact for %s %s = %+v, want %q at %v", sid, browser, c, version, r.now)
		}
	}
	check(kidA, "chrome", "0.5.0")
	check(kidB, "chrome", "0.4.3")
	check(kidA, "firefox", "0.3.2.1")
	if _, ok := r.s.Store.LastContact(kidB, "firefox"); ok {
		t.Error("Firefox report crossed account boundaries")
	}
	r.now = r.now.Add(15 * time.Second)
	post(tokA, `{"browser":"chrome","browseSec":5}`)
	check(kidA, "chrome", "")
	post(tokA, `{"browser":"firefox","extensionVersion":"<bad>","browseSec":3}`)
	check(kidA, "firefox", "")
	if got := r.s.Store.Today(kidA).BrowseSec; got != 17 {
		t.Fatalf("legacy and malformed versions must not stop time accounting, got %d", got)
	}
}

func TestBrowserDetailsRequireParentSession(t *testing.T) {
	r := newRig(t)
	r.s.Update = func() update.Status { return update.Status{Version: "0.5.0+abcd"} }
	contact := BrowserStatus{Name: "Chrome", State: "active", AgoMin: 2, ExtensionVersion: "0.4.3"}
	r.s.Browsers = func() []BrowserStatus { return []BrowserStatus{contact} }
	b := newBrowser(t, r)
	if page := b.send("GET", "/parent", nil, "").Body.String(); strings.Contains(page, "0.4.3") || strings.Contains(page, "browsers-h") {
		t.Fatal("browser details before PIN check")
	}
	if w := b.login("2468"); w.Code != 303 {
		t.Fatalf("login status %d", w.Code)
	}
	const warning = `class="browser-warning"`
	for _, lang := range []string{"en", "ka", "ru"} {
		page := b.send("GET", "/parent?lang="+lang, nil, "").Body.String()
		if !strings.Contains(page, warning) || !strings.Contains(page, "0.4.3") || !strings.Contains(page, "0.5.0") ||
			!strings.Contains(page, T(lang, "ext_scope")) || strings.Contains(page, "%!") {
			t.Errorf("%s version mismatch not displayed correctly", lang)
		}
	}
	contact.ExtensionVersion = "0.5.0"
	contact.LastContact = "2026-12-22 10:04 +04:00"
	page := b.send("GET", "/parent?lang=en", nil, "").Body.String()
	if strings.Contains(page, warning) || !strings.Contains(page, "Extension 0.5.0 · matches Guard") ||
		!strings.Contains(html.UnescapeString(page), "extension seen 2 min ago (2026-12-22 10:04 +04:00)") {
		t.Error("lost exact match with desktop build metadata or lost recent contact time")
	}
}

func TestBrowserWarnings(t *testing.T) {
	for _, tt := range []struct {
		state, version, desktop string
		ago                     int
		want                    string
	}{
		{"active", "", "0.5.0", 1, "version unknown"},
		{"active", "0.5.1", "0.5.0", 1, "Versions differ"},
		{"active", "0.5.0", "", 0, "cannot compare"},
		{"set", "0.5.0", "0.5.0", 19, "last seen 19 min ago"},
		{"set", "0.4.3", "0.5.0", 35, "Versions differ"},
		{"set", "", "0.5.0", 0, "Open this browser"},
		{"waiting", "", "0.5.0", 0, "Open this browser"},
		{"closed", "", "0.5.0", 0, "supported installation"},
	} {
		b := BrowserStatus{Name: "Chrome", State: tt.state, ExtensionVersion: tt.version, AgoMin: tt.ago}
		v, ok := browserRow(b, tt.desktop, "en")
		if !ok || !v.Attention || !strings.Contains(v.Text+" "+v.Detail, tt.want) {
			t.Errorf("browser row for %+v = %+v, want warning %q", b, v, tt.want)
		}
	}
}
