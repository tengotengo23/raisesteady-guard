package api

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/news"
	"raisesteady-guard/agent/internal/update"
)

// TestServeForBrowser serves the real parent page on 127.0.0.1:47615 (PIN 2468) for a real-browser test
// (tests/e2e/parent-login.mjs, P2-157) until KG_SERVE_SECONDS pass or /__stop is asked (this test's own
// address, not the agent's). Runs only with KG_SERVE_SECONDS set. KG_SERVE_NEWS=on|ask adds the news box (P2-252):
// "on" with two sample notes (a layout check at the owner's font size), "ask" with the Turn on question.
func TestServeForBrowser(t *testing.T) {
	n, _ := strconv.Atoi(os.Getenv("KG_SERVE_SECONDS"))
	if n <= 0 {
		t.Skip("KG_SERVE_SECONDS not set")
	}
	r := newRig(t)
	r.now = time.Now()
	if v := os.Getenv("KG_SERVE_NEWS"); v == "on" || v == "ask" {
		r.s.News = &fakeNews{items: []news.Item{
			{ID: "s-1", Date: "2026-11-18", Title: map[string]string{"en": "Version 0.4.4: news on this page", "ka": "ვერსია 0.4.4: სიახლეები ამ გვერდზე"},
				Body: map[string]string{"en": "You can now get short news from us here.\nTurn it off at any time.", "ka": "ახლა აქ მოკლე სიახლეებს მიიღებთ.\nნებისმიერ დროს შეგიძლიათ გამორთოთ."},
				Link: "https://raisesteady.com/guard/"},
			{ID: "s-2", Date: "2026-11-10", Title: map[string]string{"en": strings.Repeat("Long title ", 7)}, Body: map[string]string{"en": strings.Repeat("A long line of text without breaks ", 17)}},
		}}
		if v == "on" {
			r.cfg.News = core.NewsOn
		}
	}
	switch os.Getenv("KG_SERVE_FIXTURE") {
	case "now":
		nowFixture(r)
	case "ready":
		readyFixture(t, r)
	case "setup": // the first-run setup, as the package leaves it
		r = waitingRig(t)
		r.now = time.Now()
	}
	h := r.s.Handler()
	srv := &http.Server{Addr: "127.0.0.1:47615"}
	srv.Handler = http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if q.URL.Path == "/__stop" {
			go srv.Close()
			return
		}
		h.ServeHTTP(w, q)
	})
	go func() { time.Sleep(time.Duration(n) * time.Second); srv.Close() }()
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		t.Fatal(err)
	}
}

// nowFixture is a fictional family for tests/e2e/parent-now.mjs (P2-416), clearly a test fixture: Ana's Chrome
// reports Guard 0.9.0's extension, her Firefox still runs 0.8.1 until the parent presses Check again (the fixture
// then reports 0.9.0, as a browser does after it fetches the update), and Luka's Edge must never show on Ana's page.
// The console is Ana's, so Parent mode can start; the clock stands still, as in every rig.
func nowFixture(r *rig) {
	r.s.Update = func() update.Status { return update.Status{Version: "0.9.0"} }
	var updated atomic.Bool
	r.s.Recheck = func() { updated.Store(true) }
	r.s.Browsers = func() []BrowserStatus {
		fx := "0.8.1"
		if updated.Load() {
			fx = "0.9.0"
		}
		at := r.now.Format("2006-01-02 15:04 -07:00")
		return []BrowserStatus{
			{Name: "Google Chrome", SID: kidA, Account: "Ana", State: "active", AgoMin: 1, ExtensionVersion: "0.9.0", LastContact: at},
			{Name: "Firefox", SID: kidA, Account: "Ana", State: "active", AgoMin: 2, ExtensionVersion: fx, LastContact: at},
			{Name: "Microsoft Edge", SID: kidB, Account: "Luka", State: "active", AgoMin: 1, ExtensionVersion: "0.9.0", LastContact: at},
		}
	}
	a := &r.cfg.Accounts[0].Settings
	a.BrowseMin, a.VideoMin, a.Weekend.On, a.Homework.On, a.PauseUntil = 90, 30, false, false, ""
	a.Bedtime = core.Bedtime{Start: "07:00", End: "07:00"} // no bedtime before midnight unless one fits below
	if t := r.now.Add(2 * time.Hour); t.Day() == r.now.Day() {
		a.Bedtime = core.Bedtime{Start: t.Format("15") + ":00", End: "07:00"}
	}
	r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","extensionVersion":"0.9.0","browseSec":60}`})
	r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"site","domain":"science-fair.example"}`})
	user := Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, true }}
}

// readyFixture is a fictional family for tests/e2e/parent-ready.mjs (P2-416), clearly a test fixture: a family build
// of Guard whose RaiseSteady is a test server on loopback that confirms this computer. Luka (13–15) has online hints
// allowed, a 30-day trial pass and one practice round this week; Ana (6–8) practises on this computer only.
func readyFixture(t *testing.T, r *rig) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	oldKey, oldURL, oldTransport := TutorKey, TutorAccountURL, http.DefaultTransport
	t.Cleanup(func() { TutorKey, TutorAccountURL, http.DefaultTransport = oldKey, oldURL, oldTransport })
	relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if q.URL.Path != "/guard-ai/permission" {
			http.NotFound(w, q)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(relay.Close)
	TutorKey, TutorAccountURL = base64.RawURLEncoding.EncodeToString(pub), relay.URL+"/guard-ai/"
	http.DefaultTransport = relay.Client().Transport
	r.s.Update = func() update.Status { return update.Status{Version: "0.9.0"} }
	r.s.Browsers = func() []BrowserStatus {
		at := r.now.Format("2006-01-02 15:04 -07:00")
		return []BrowserStatus{
			{Name: "Google Chrome", SID: kidA, Account: "Ana", State: "active", AgoMin: 1, ExtensionVersion: "0.9.0", LastContact: at},
			{Name: "Microsoft Edge", SID: kidB, Account: "Luka", State: "active", AgoMin: 1, ExtensionVersion: "0.9.0", LastContact: at},
		}
	}
	exp := fmt.Sprint(r.now.Add(30 * 24 * time.Hour).Unix())
	sig := ed25519.Sign(priv, []byte("guard-ai-trial-v1/"+deviceCode(r.cfg.InstallID)+"/"+exp))
	r.cfg.TutorPass = "T." + exp + "." + base64.RawURLEncoding.EncodeToString(sig)
	for i := range r.cfg.Accounts {
		r.cfg.Accounts[i].TutorEnabled = true
	}
	r.cfg.Accounts[1].StudyEnabled, r.cfg.Accounts[1].StudyOnline = true, true
	r.cfg.Accounts[1].Settings.Bedtime = core.Bedtime{Start: "07:00", End: "07:00"} // the real clock may say bedtime
	if w := r.do(req{method: "POST", path: "/v1/tutor", token: tokB, body: `{"skill":"brackets","event":"guided"}`}); w.Code != 200 {
		t.Fatalf("practice: %d", w.Code)
	}
}
