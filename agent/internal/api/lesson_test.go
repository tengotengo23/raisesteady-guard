package api

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestLessonGrant(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	r.cfg.Accounts[0].TutorEnabled = true
	r.cfg.Accounts[0].StudyEnabled = true
	post := func(csrf string) int {
		w := b.send("POST", "/parent/lesson", url.Values{"csrf": {csrf}, "a": {"0"}}, base)
		if strings.Contains(w.Body.String(), tokA) {
			t.Fatal("browser token appeared")
		}
		return w.Code
	}
	if post("stale") == 200 || len(r.s.lessons) > 0 {
		t.Fatal("stale CSRF accepted")
	}
	if post(b.csrf()) != 200 || len(r.s.sessions) != 0 || len(r.s.lessons) != 1 {
		t.Fatal("missing launch, sign-out or generated assets (node tools/build-study.mjs)")
	}
	var key string
	for k := range r.s.lessons {
		key = k
	}
	if w := r.do(req{path: "/v1/state", token: key}); w.Code == 200 {
		t.Fatal("wrong scope")
	}
	turn := func(origin, k string) int {
		return r.do(req{method: "POST", path: "/study/turn", token: tokB, origin: origin, hdr: map[string]string{"X-Study-Session": k},
			body: fmt.Sprintf(`{"version":%d,"lang":"en","subject":"science"}`, r.cfg.SettingsVersion)}).Code
	}
	if turn(base, key) != 200 || turn("https://other.invalid", key) != 403 || turn(base, tokA) != 403 {
		t.Fatal("lesson origin or grant")
	}
	if n, _ := r.s.Store.StudyReport(kidA); n != 1 {
		t.Fatal("overridden account")
	}
	r.now = r.now.Add(time.Minute * 20)
	if turn(base, key) != 403 {
		t.Fatal("expired grant")
	}
}
