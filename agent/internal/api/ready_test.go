package api

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/update"
)

// "Check this computer before subscribing" (P2-416). Each tick comes from this computer. Only
// "Ask RaiseSteady now" reaches the network, with the computer code and pass alone, and a link
// or a reload cannot show a confirmation that did not happen.
func TestReadinessBeforeSubscribing(t *testing.T) {
	r := newRig(t)
	old, host := TutorKey, TutorAccountURL
	defer func() { TutorKey, TutorAccountURL = old, host }()
	r.s.Update = func() update.Status { return update.Status{Version: "0.9.0"} }
	r.s.Browsers = func() []BrowserStatus {
		return []BrowserStatus{
			{Name: "Google Chrome", State: "active", ExtensionVersion: "0.9.0", SID: kidA},
			{Name: "Google Chrome", State: "active", ExtensionVersion: "0.9.0", SID: kidB},
		}
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	page := func(a string, want []string, not ...string) string {
		t.Helper()
		w := b.send("GET", "/parent?lang=en&a="+a, nil, "")
		body := w.Body.String()
		if w.Code != 200 {
			t.Fatalf("page %s: %d", a, w.Code)
		}
		for _, s := range want {
			if !strings.Contains(body, s) {
				t.Fatalf("profile %s: missing %q", a, s)
			}
		}
		for _, s := range not {
			if strings.Contains(body, s) {
				t.Fatalf("profile %s: unexpected %q", a, s)
			}
		}
		return body
	}
	ask := func(a string) string {
		t.Helper()
		w := b.send("POST", "/parent/tutor-check", url.Values{"csrf": {b.csrf()}, "a": {a}, "lang": {"en"}}, base)
		if w.Code != http.StatusSeeOther {
			t.Fatalf("ask %s: %d", a, w.Code)
		}
		return w.Header().Get("Location")
	}
	enable := func(pass string) {
		t.Helper()
		b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {"1"}, "action": {"enable"}, "study": {"on"}, "online": {"on"}, "pass": {pass}}, base)
		if r.cfg.TutorPass != pass || !r.cfg.Accounts[1].StudyOnline {
			t.Fatal("the pass or the permission was not saved")
		}
	}

	// The free build: online hints are not in this copy, so no price, no button and no network.
	TutorKey, TutorAccountURL = "local", ""
	page("1", []string{T("en", "ready_h"), T("en", "ready_free"), T("en", "ready_browsers_ok"), T("en", "ready_practice_off")},
		T("en", "ready_ask"), "/parent/tutor-check", T("en", "ready_cost"))
	if loc := ask("1"); !strings.Contains(loc, "err=bad_input") {
		t.Fatalf("the free build asked RaiseSteady: %s", loc)
	}
	// A younger child on the same computer keeps learning here.
	page("0", []string{tf("en", "ready_young", "Ana")}, T("en", "ready_ask"), T("en", "ready_cost"))

	// A family build, with a simulated RaiseSteady on loopback.
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	TutorKey = base64.RawURLEncoding.EncodeToString(pub)
	var status, calls atomic.Int32
	status.Store(http.StatusNoContent)
	relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		calls.Add(1)
		var q map[string]string
		if req.URL.Path != "/guard-ai/permission" || json.NewDecoder(req.Body).Decode(&q) != nil || len(q) != 2 ||
			q["code"] != deviceCode(r.cfg.InstallID) || q["pass"] != r.cfg.TutorPass {
			t.Errorf("more than the computer code and pass reached RaiseSteady: %s %v", req.URL.Path, q)
		}
		w.WriteHeader(int(status.Load()))
	}))
	defer relay.Close()
	TutorAccountURL = relay.URL + "/guard-ai/"
	originalTransport := http.DefaultTransport
	http.DefaultTransport = relay.Client().Transport
	defer func() { http.DefaultTransport = originalTransport }()

	code := deviceCode(r.cfg.InstallID)
	page("1", []string{tf("en", "ready_not", "Luka"), T("en", "ready_practice_off"), tf("en", "ready_online_study", T("en", "studyEnable")),
		tf("en", "ready_pass_none", code), `href="` + TutorAccountURL + `" target="_blank" rel="noopener noreferrer"`,
		T("en", "ready_cost"), T("en", "ready_sent"),
		// Five different things, never mixed up: the pass ends, renewing, turning hints off, disconnecting, cancelling payment.
		T("en", "ready_end"), T("en", "ready_renew"), T("en", "ready_off"), T("en", "ready_cut"), T("en", "ready_cancel")}, T("en", "ready_ask"))
	if loc := ask("1"); !strings.Contains(loc, "err=passInvalid") || calls.Load() != 0 {
		t.Fatalf("asked without a pass: %s, %d calls", loc, calls.Load())
	}
	page("0", []string{tf("en", "ready_young", "Ana")}, T("en", "ready_ask"), T("en", "ready_cost"))

	sign := func(prefix, domain string, until time.Time) string {
		exp := fmt.Sprint(until.Unix())
		return prefix + exp + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(domain+code+"/"+exp)))
	}
	end := r.now.Add(30 * 24 * time.Hour)
	trial := sign("T.", "guard-ai-trial-v1/", end)
	enable(trial)
	page("1", []string{tf("en", "ready_pass_trial", end.Format("2006-01-02")), T("en", "ready_online_ok"), T("en", "ready_practice_new"),
		T("en", "ready_check_new"), T("en", "ready_ask"), tf("en", "ready_today", 0, 10) + " " + tf("en", "ready_shared", 10), T("en", "studyShared"),
		tf("en", "ready_not", "Luka")}, trial)

	// One practice round on this computer: everything here is ready, RaiseSteady is not asked yet.
	for _, event := range []string{"guided", "first"} {
		if w := r.do(req{method: "POST", path: "/v1/tutor", token: tokB, body: `{"skill":"brackets","event":"` + event + `"}`}); w.Code != 200 {
			t.Fatalf("practice %s: %d", event, w.Code)
		}
	}
	page("1", []string{tf("en", "ready_practice_ok", 2), tf("en", "ready_local", "Luka")}, tf("en", "ready_yes", "Luka"))
	if calls.Load() != 0 {
		t.Fatal("the page itself reached the network")
	}

	// A confirmation shows only after a real answer, with its time, in the card the answer opens.
	loc := ask("1")
	if !strings.HasSuffix(loc, "&sec=ready#ready") || calls.Load() != 1 {
		t.Fatalf("ask: %s, %d calls", loc, calls.Load())
	}
	if w := b.send("GET", strings.TrimSuffix(loc, "#ready"), nil, ""); !strings.Contains(w.Body.String(), `id="ready" open>`) ||
		!strings.Contains(w.Body.String(), tf("en", "ready_check_yes", r.now.Format("15:04"))) {
		t.Fatalf("the answer did not open the card: %d", w.Code)
	}
	page("1", []string{tf("en", "ready_check_yes", r.now.Format("15:04")), tf("en", "ready_yes", "Luka"), `id="ready">`})

	// Ten minutes later, or with another pass, the answer no longer counts.
	r.now = r.now.Add(11 * time.Minute)
	b.login("2468")
	page("1", []string{T("en", "ready_check_new"), tf("en", "ready_local", "Luka")}, tf("en", "ready_yes", "Luka"))
	ask("1")
	paid := sign("", "guard-ai-v1/", end)
	enable(paid)
	page("1", []string{tf("en", "ready_pass_paid", end.Format("2006-01-02")), T("en", "ready_check_new"),
		tf("en", "ready_today", 0, 30) + " " + tf("en", "ready_shared", 30)}, tf("en", "ready_yes", "Luka"))

	// A refusal, an outage, an answer this Guard does not understand and no connection never read as ready. Each one
	// names the next step, and none shows the bare number.
	account := `href="` + TutorAccountURL + `" target="_blank" rel="noopener noreferrer"`
	for _, c := range []struct {
		code int32
		key  string
	}{{403, "ready_check_no"}, {429, "ready_check_wait"}, {500, "ready_check_busy"}, {502, "ready_check_busy"}, {503, "ready_check_busy"},
		{400, "ready_check_odd"}, {404, "ready_check_odd"}, {302, "ready_check_odd"}, {200, "ready_check_odd"}} {
		status.Store(c.code)
		ask("1")
		body := page("1", []string{tf("en", c.key, r.now.Format("15:04")), tf("en", "ready_not", "Luka")}, tf("en", "ready_yes", "Luka"),
			tf("en", "ready_local", "Luka"), fmt.Sprintf("code %d", c.code), "%!")
		_, row, found := strings.Cut(body, "<b>"+T("en", "ready_check_l")+":</b>")
		row, _, _ = strings.Cut(row, "</li>")
		if !found || strings.Contains(row, account) != (c.code == 403) {
			t.Fatalf("%d: the family account is the next step only after a refusal: %s", c.code, row)
		}
	}
	relay.Close()
	ask("1")
	page("1", []string{tf("en", "ready_check_off", r.now.Format("15:04")), tf("en", "ready_not", "Luka")}, tf("en", "ready_yes", "Luka"))

	// A younger child's page never asks, whatever the family build allows.
	before := calls.Load()
	if loc := ask("0"); !strings.Contains(loc, "err=bad_input") || calls.Load() != before {
		t.Fatalf("asked for a younger child: %s", loc)
	}
}

// Every sentence a parent can meet here exists in all three languages, with the same number of values to fill in.
func TestReadinessTextInEveryLanguage(t *testing.T) {
	for key, values := range map[string]int{
		"ready_check_yes": 1, "ready_check_no": 1, "ready_check_wait": 1, "ready_check_busy": 1, "ready_check_off": 1, "ready_check_odd": 1,
		"ready_today": 2, "ready_shared": 1, "ready_fallback": 0, "studyQuota": 0, "studyPlan": 0, "studyShared": 0,
		"ready_end_l": 0, "ready_end": 0, "ready_renew_l": 0, "ready_renew": 0, "ready_off_l": 0, "ready_off": 0,
		"ready_cut_l": 0, "ready_cut": 0, "ready_cancel_l": 0, "ready_cancel": 0,
	} {
		seen := map[string]bool{}
		for _, lang := range []string{"en", "ka", "ru"} {
			text := T(lang, key)
			if text == "" || text == key || seen[text] || strings.Count(text, "%") != values || strings.ContainsAny(text, `'"`) {
				t.Errorf("%s in %s: %q", key, lang, text)
			}
			seen[text] = true
		}
	}
}
