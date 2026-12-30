package api

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestR3ExpiryBoundary(t *testing.T) {
	if pageOpen(t, sessionTTL) {
		t.Fatal("parent session still works at its expiry")
	}
}

func TestR3LessonFontsAndTime(t *testing.T) {
	for _, move := range []time.Duration{-time.Minute, 19 * time.Minute, 20 * time.Minute} {
		r := newRig(t)
		b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
		b.login("2468")
		r.cfg.Accounts[0].TutorEnabled = true
		r.cfg.Accounts[0].StudyEnabled = true
		w := b.send("POST", "/parent/lesson", url.Values{"csrf": {b.csrf()}, "a": {"0"}}, base)
		if w.Code != 200 || len(r.s.lessons) != 1 {
			t.Fatal("lesson launch failed")
		}
		csp := w.Header().Get("Content-Security-Policy")
		for _, need := range []string{"default-src 'none';", "font-src 'self';", "script-src 'nonce-", "style-src 'nonce-", "connect-src 'self';", "frame-ancestors 'none'"} {
			if !strings.Contains(csp, need) {
				t.Errorf("missing policy %s", need)
			}
		}
		if strings.Count(csp, "font-src") != 1 || strings.Contains(csp, "unsafe-inline") {
			t.Error("font source or inline policy")
		}
		for key := range r.s.lessons {
			r.now = r.now.Add(move)
			n := r.do(req{method: "POST", path: "/study/end", origin: base, hdr: map[string]string{"X-Study-Session": key}}).Code
			if (move == 19*time.Minute && n != 204) || (move != 19*time.Minute && n != 403) {
				t.Errorf("unexpected grant status %d after %v", n, move)
			}
		}
	}
}

func TestR3ElapsedDeadline(t *testing.T) {
	now := time.Now().Round(0)
	w := newGrantWindow(now, time.Minute)
	if !w.valid(now, now.Add(time.Minute)) {
		t.Fatal("new grant unavailable")
	}
	w.deadline = time.Now().Add(-time.Second)
	if w.valid(now, now.Add(time.Minute)) {
		t.Fatal("clock correction extended a grant")
	}
}
