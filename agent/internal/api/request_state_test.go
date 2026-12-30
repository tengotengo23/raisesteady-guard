package api

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// P2-416: the block page learns what happened to the child's own request, so a reload shows
// "waiting", "yes", "ended", "no" or "ended by your parent" instead of a second identical request.
func TestRequestStateForTheBlockPage(t *testing.T) {
	r := newRig(t)
	const one, two, three = "A0bc-def_G1", "A0bc-def_G2", "A0bc-def_G3"
	video := func(id string) string { return `{"kind":"video","videoId":"` + id + `"}` }
	state := func(token, body string) (string, int64) {
		t.Helper()
		w := r.do(req{method: "POST", path: "/v1/request-state", token: token, body: body})
		if w.Code != http.StatusOK {
			t.Fatalf("request-state %s: %d %s", body, w.Code, w.Body)
		}
		if strings.Contains(w.Body.String(), "school") || strings.Contains(w.Body.String(), "note") {
			t.Fatalf("the note leaked: %s", w.Body)
		}
		var out struct {
			State       string `json:"state"`
			RemainingMS int64  `json:"remainingMs"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out.State, out.RemainingMS
	}
	expect := func(token, body, want string) {
		t.Helper()
		if got, _ := state(token, body); got != want {
			t.Fatalf("%s: got %q, want %q", body, got, want)
		}
	}
	ask := func(body string) {
		t.Helper()
		body = strings.TrimSuffix(body, "}") + `,"note":"for school"}`
		if w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: body}); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ok":true`) {
			t.Fatalf("request: %d %s", w.Code, w.Body)
		}
	}
	refused := func(body, want string) {
		t.Helper()
		n := len(r.s.Store.Requests(kidA))
		w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: body})
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"refused":"`+want+`"`) || len(r.s.Store.Requests(kidA)) != n {
			t.Fatalf("%s came back the same day: %d %s", body, w.Code, w.Body)
		}
	}
	for _, bad := range []string{`{"kind":"video","videoId":"bad"}`, `{"kind":"site"}`, `{"kind":"app"}`, `{"kind":"video","videoId":"` + one + `","domain":"youtube.com"}`, `{`} {
		if w := r.do(req{method: "POST", path: "/v1/request-state", token: tokA, body: bad}); w.Code != http.StatusBadRequest {
			t.Fatalf("accepted %s: %d", bad, w.Code)
		}
	}
	if w := r.do(req{method: "POST", path: "/v1/request-state", body: video(one)}); w.Code == http.StatusOK {
		t.Fatal("answered without the account token")
	}
	expect(tokA, video(one), "none")
	ask(video(one))
	expect(tokA, video(one), "pending")
	expect(tokB, video(one), "none") // another account never sees it
	expect(tokA, video(two), "none") // nor another video

	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	answer := func(id, ans string) {
		t.Helper()
		w := b.send("POST", "/parent/request", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "id": {id}, "answer": {ans}, "lang": {"en"}}, self)
		if loc := w.Header().Get("Location"); !strings.Contains(loc, "ok=req_done") {
			t.Fatalf("answer %s: %s", ans, loc)
		}
	}
	answer(r.s.Store.Requests(kidA)[0].ID, "video15")
	if got, left := state(tokA, video(one)); got != "approved" || left != (15*time.Minute).Milliseconds() {
		t.Fatalf("approved: %q %d", got, left)
	}
	expect(tokB, video(one), "none")
	r.now = r.now.Add(15 * time.Minute)
	expect(tokA, video(one), "expired") // the child may ask again
	b.login("2468")                     // the parent page signed itself out after 10 idle minutes

	ask(video(two))
	answer(r.s.Store.Requests(kidA)[0].ID, "no")
	expect(tokA, video(two), "declined")
	expect(tokA, video(one), "expired")
	// P2-418: "No" holds until tomorrow. Before P2-418 the same video could be asked for again at once
	// (`ask(video(two))` then "pending": "the page decides whether to offer it"); now the agent refuses it, so the
	// block page's "You can ask again tomorrow" is true. Restart and next-day checks: TestRequestRefusalLastsTheDay.
	refused(video(two), "declined")
	expect(tokA, video(two), "declined")
	ask(video(three))
	expect(tokA, video(three), "pending")
	answer(r.s.Store.Requests(kidA)[0].ID, "video15")
	expect(tokA, video(three), "approved")
	answer(three, "revoke-video")
	expect(tokA, video(three), "revoked")
	refused(video(three), "revoked")

	site, other := `{"kind":"site","domain":"Games.Example"}`, `{"kind":"site","domain":"games.example"}`
	ask(site)
	expect(tokA, other, "pending") // the same domain, normalized
	answer(r.s.Store.Requests(kidA)[0].ID, "no")
	expect(tokA, site, "declined")
	ask(`{"kind":"time"}`)
	expect(tokA, `{"kind":"time"}`, "pending")
	answer(r.s.Store.Requests(kidA)[0].ID, "15")
	expect(tokA, `{"kind":"time"}`, "none") // extra time needs no message: the page itself lifts

	// Midnight forgets the answers, and the refusals kept for the day end with it.
	r.now = r.now.Add(24 * time.Hour)
	for _, body := range []string{video(one), video(two), video(three), site} {
		expect(tokA, body, "none")
	}

	// Parent mode: the child's pages are not in use, so there is nothing to show.
	b.login("2468")
	user := Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return user, true }}
	b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"parent"}, "idle": {"10"}}, base)
	if r.s.state(r.cfg, 0).Access.Mode != "parent" {
		t.Fatal("parent mode did not start")
	}
	if w := r.do(req{method: "POST", path: "/v1/request-state", token: tokA, body: video(one)}); w.Code != http.StatusForbidden {
		t.Fatalf("parent mode: %d", w.Code)
	}
}

// Answers stay bounded per account and a newer answer to the same request replaces the older one.
func TestRequestAnswersBounded(t *testing.T) {
	var a requestAnswers
	now := time.Date(2026, 11, 3, 15, 0, 0, 0, time.Local)
	for i := 0; i < 50; i++ {
		a.note(kidA, store.Request{Kind: "site", Domain: "s" + string(rune('a'+i%26)) + ".example"}, "declined", now)
	}
	if n := len(a.byAccount[kidA]); n != maxAnswers {
		t.Fatalf("kept %d answers", n)
	}
	q := store.Request{Kind: "site", Domain: "x.example"}
	a.note(kidA, q, "declined", now)
	a.note(kidA, q, "approved", now)
	if got := a.last(kidA, q, now); got != "approved" {
		t.Fatalf("newest answer: %q", got)
	}
	if got := a.last(kidB, q, now); got != "" {
		t.Fatalf("another account: %q", got)
	}
}

// P2-416: a video approval made after a pause, bedtime or homework time began, or after today's time ran
// out, would run out unseen. The parent page says why; the request stays, no pass starts and the child's
// page keeps showing "waiting". Once the rule no longer holds, the same request is approved as usual.
func TestVideoApprovalWaitsForTheRules(t *testing.T) {
	r := newRig(t) // Tuesday 15:00
	const one = "A0bc-def_G1"
	body := `{"kind":"video","videoId":"` + one + `"}`
	if w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: body}); w.Code != http.StatusOK {
		t.Fatalf("request: %d %s", w.Code, w.Body)
	}
	id := r.s.Store.Requests(kidA)[0].ID
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	answer := func(ans string) string {
		t.Helper()
		w := b.send("POST", "/parent/request", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "id": {id}, "answer": {ans}, "lang": {"en"}}, self)
		return w.Header().Get("Location")
	}
	waits := func(name, key string, set func(s *core.Settings)) {
		t.Helper()
		r.setSettings(0, set)
		for _, ans := range []string{"video15", "supervise"} {
			if loc := answer(ans); !strings.Contains(loc, "err="+key) {
				t.Fatalf("%s, %s: %s", name, ans, loc)
			}
		}
		if len(r.s.Store.Requests(kidA)) != 1 || r.s.videoPasses.active(r.cfg.Accounts[0], r.now) != nil {
			t.Fatalf("%s: the request was used up or a pass started", name)
		}
		w := r.do(req{method: "POST", path: "/v1/request-state", token: tokA, body: body})
		if !strings.Contains(w.Body.String(), `"pending"`) {
			t.Fatalf("%s: the child's page should still wait: %s", name, w.Body)
		}
		page := b.send("GET", "/parent?lang=en&a=0&sec=requests&err="+key, nil, self).Body.String()
		if want := T("en", key); !strings.Contains(page, strings.ReplaceAll(want, "'", "&#39;")) {
			t.Fatalf("%s: the page does not explain it", name)
		}
	}
	waits("pause", "req_wait_pause", func(s *core.Settings) { s.PauseUntil = r.now.Add(time.Hour).Format(time.RFC3339) })
	waits("bedtime", "req_wait_bed", func(s *core.Settings) { s.PauseUntil, s.Bedtime = "", core.Bedtime{Start: "14:30", End: "07:00"} })
	waits("homework", "req_wait_hw", func(s *core.Settings) {
		s.Bedtime, s.Homework = core.Bedtime{Start: "21:00", End: "07:00"}, core.Window{On: true, Start: "14:00", End: "16:00"}
	})
	r.setSettings(0, func(s *core.Settings) { s.Homework.On, s.BrowseMin = false, 1 })
	for total := 30; r.s.Store.Today(kidA).BrowseSec < 60 && total <= 600; total += 30 {
		r.now = r.now.Add(30 * time.Second) // usage counts only time that really passed
		r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","browseSec":` + strconv.Itoa(total) + `}`})
	}
	if used := r.s.Store.Today(kidA).BrowseSec; used < 60 {
		t.Fatalf("the fixture did not use up the minute: %d s", used)
	}
	waits("time used up", "req_wait_time", func(s *core.Settings) {})

	r.setSettings(0, func(s *core.Settings) { s.BrowseMin = 600 })
	if loc := answer("video15"); !strings.Contains(loc, "ok=req_done") {
		t.Fatalf("approval after the rules allow it: %s", loc)
	}
	if p := r.s.videoPasses.active(r.cfg.Accounts[0], r.now); p == nil || p.VideoID != one || len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatalf("the approval did not start exactly one pass: %+v", p)
	}
	if loc := answer("video15"); !strings.Contains(loc, "err=req_gone") {
		t.Fatalf("a second answer must find nothing: %s", loc)
	}
}
