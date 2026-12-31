package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"raisesteady-guard/agent/internal/core"
	"strings"
	"testing"
	"time"
)

func TestOfflinePack(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	launch := func(mode, csrf string) int {
		w := b.send("POST", "/parent/lesson", url.Values{"csrf": {csrf}, "a": {"0"}, "mode": {mode}, "lang": {"ka"}}, base)
		if strings.Contains(w.Body.String(), tokA) {
			t.Fatal("profile credential exposed")
		}
		if w.Code == 200 && (!strings.Contains(w.Body.String(), "/offline/screen.js") || !strings.Contains(w.Header().Get("Content-Security-Policy"), "connect-src 'self'")) {
			t.Fatal("missing restricted screen")
		}
		return w.Code
	}
	if !offlineReady() {
		t.Fatal("build the study assets first")
	}
	if launch("manage", "") == 200 {
		t.Fatal("no PIN")
	}
	b.login("2468")
	if launch("manage", "stale") == 200 || launch("manage", b.csrf()) != 200 || len(r.s.lessons) != 0 {
		t.Fatal("management scope")
	}
	if launch("offline", b.csrf()) == 200 {
		t.Fatal("no consent")
	}
	r.cfg.Accounts[0].TutorEnabled = true
	r.cfg.Accounts[0].StudyEnabled = true
	r.cfg.Accounts[0].BlockAI = true
	if launch("offline", b.csrf()) != 403 {
		t.Fatal("AI block ignored at launch")
	}
	r.cfg.Accounts[0].BlockAI = false
	if launch("offline", b.csrf()) != 200 || len(r.s.sessions) != 0 {
		t.Fatal("parent not signed out")
	}
	key := ""
	for k := range r.s.lessons {
		key = k
	}
	post := func(route, body, origin string) int {
		return r.do(req{method: "POST", path: "/study/" + route, origin: origin, hdr: map[string]string{"X-Study-Session": key}, body: body}).Code
	}
	plain := fmt.Sprintf(`{"version":%d,"subject":"science","lang":"ka"}`, r.cfg.SettingsVersion)
	if post("turn", plain, base) != 403 || post("reserve", "", "https://other.invalid") != 403 || post("reserve", "{}", base) != 403 {
		t.Fatal("reservation required")
	}
	if post("reserve", "", base) != 200 || post("reserve", "", base) != 409 {
		t.Fatal("one model at a time")
	}
	for _, k := range []string{"text", "previous"} {
		if post("turn", plain[:len(plain)-1]+",\""+k+"\":\"sample\"}", base) != 403 {
			t.Fatal("free text")
		}
	}
	if post("cancel", "", base) != 204 || post("turn", plain, base) != 403 {
		t.Fatal("cancelled")
	}
	if post("reserve", "", base) != 200 || post("turn", plain, base) != 200 || post("turn", plain, base) != 403 {
		t.Fatal("count once")
	}
	if n, _ := r.s.Store.StudyReport(kidA); n != 1 {
		t.Fatal("count")
	}
	if post("reserve", "", base) != 200 {
		t.Fatal("reserve")
	}
	r.cfg.Accounts[0].StudyEnabled = false
	if post("turn", plain, base) != 403 || post("reserve", "", base) != 403 {
		t.Fatal("withdrawn consent")
	}
	r.cfg.Accounts[0].StudyEnabled = true
	if post("reserve", "", base) != 200 {
		t.Fatal("reserve")
	}
	r.now = r.now.Add(76 * time.Second)
	if post("turn", plain, base) != 403 || post("reserve", "", base) != 200 {
		t.Fatal("stale work")
	}
	r.cfg.SettingsVersion++
	if post("turn", plain, base) != 403 {
		t.Fatal("stale policy")
	}
	if w := r.do(req{path: "/offline/screen.html"}); w.Code == 200 {
		t.Fatal("template served")
	}
}

func TestLiveOfflinePolicy(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	r.cfg.Accounts[0].TutorEnabled = true
	r.cfg.Accounts[0].StudyEnabled = true
	b.login("2468")
	w := b.send("POST", "/parent/lesson", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"offline"}}, base)
	if w.Code != 200 {
		t.Fatal("launch")
	}
	var key string
	for k := range r.s.lessons {
		key = k
	}
	expiry := r.s.lessons[key].expires
	post := func(path, body, origin string) (int, []byte) {
		w := r.do(req{path: "/study/" + path, method: "POST", origin: origin, body: body, hdr: map[string]string{"X-Study-Session": key}})
		return w.Code, w.Body.Bytes()
	}
	check := func(path, body string, status int) {
		if n, _ := post(path, body, base); n != status {
			t.Fatalf("%s returned %d, expected %d", path, n, status)
		}
	}
	update := func(fn func(*core.Account)) {
		if err := r.s.update(func(c *core.Config) error { fn(&c.Accounts[0]); return nil }); err != nil {
			t.Fatal(err)
		}
	}
	snapshot := func(want bool) int {
		n, p := post("policy", "", base)
		var status struct {
			Band    string
			Version int
			Cats    map[string]bool
		}
		if n != 200 || json.Unmarshal(p, &status) != nil || status.Band != "6-8" || status.Cats["nasa"] != want || status.Version != r.cfg.SettingsVersion || !r.s.lessons[key].expires.Equal(expiry) {
			t.Fatal("wrong live filter snapshot")
		}
		for _, s := range []string{tokA, tokB, kidA, kidB, key} {
			if strings.Contains(string(p), s) {
				t.Fatal("leaked profile")
			}
		}
		return status.Version
	}
	turn := func(version int, subject string) string {
		return fmt.Sprintf(`{"version":%d,"subject":"%s","lang":"en"}`, version, subject)
	}
	if n, _ := post("policy", "", "https://other.invalid"); n != 403 {
		t.Fatal("origin")
	}
	check("policy", "{}", 403)
	old := snapshot(false)
	check("reserve", "", 200)
	update(func(a *core.Account) { a.OptIn = map[string]bool{"nasa": true} })
	check("turn", turn(old, "science"), 403)
	next := snapshot(true)
	check("turn", turn(next, "science"), 403)
	check("reserve", "", 200)
	check("turn", turn(next, "history"), 403)
	check("turn", turn(next, "math"), 200)
	n, counts := r.s.Store.StudyReport(kidA)
	if n != 1 || counts["math"] != 1 || counts["science"] != 0 {
		t.Fatal("stale answer charged or wrong subject")
	}
	update(func(a *core.Account) { a.TopicsOff = true })
	current := snapshot(false)
	check("reserve", "", 200)
	// A direct settings refresh must also be safe without a version bump.
	r.cfg.Accounts[0].TopicsOff = false
	check("turn", turn(current, "math"), 403)
	snapshot(true)
	check("reserve", "", 200)
	update(func(a *core.Account) { a.BlockAI = true })
	update(func(a *core.Account) { a.BlockAI = false })
	check("policy", "", 403)
	check("turn", turn(r.cfg.SettingsVersion, "science"), 403)
	if r.s.offlineOwner != "" {
		t.Fatal("revoked lesson still owns the reservation")
	}
	if n, _ := r.s.Store.StudyReport(kidA); n != 1 {
		t.Fatal("charge after revocation")
	}
}

func TestOfflineAgeAndIdentity(t *testing.T) {
	for _, band := range []string{"3-5", "6-8", "9-12", "13-15", "16-17"} {
		t.Run(band, func(t *testing.T) {
			r := newRig(t)
			b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
			a := &r.cfg.Accounts[0]
			a.Band = band
			a.TutorEnabled = true
			a.StudyEnabled = true
			b.login("2468")
			w := b.send("POST", "/parent/lesson", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"offline"}}, base)
			if band == "3-5" {
				if w.Code != 403 {
					t.Fatal("under age")
				}
				return
			}
			if w.Code != 200 {
				t.Fatal("no eligible launch")
			}
			var key string
			for k := range r.s.lessons {
				key = k
			}
			post := func() int {
				return r.do(req{path: "/study/policy", method: "POST", origin: base, hdr: map[string]string{"X-Study-Session": key}}).Code
			}
			if post() != 200 {
				t.Fatal("policy unavailable")
			}
			switch band {
			case "6-8":
				a.Band = "9-12"
			case "9-12":
				a.SID = "other"
			case "13-15":
				a.TutorEnabled = false
			case "16-17":
				a.PauseUntil = r.now.Add(time.Hour).Format(time.RFC3339)
			}
			if post() != 403 {
				t.Fatal("scope drift")
			}
		})
	}
}
