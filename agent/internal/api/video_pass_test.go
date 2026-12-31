package api

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestVideoRequestSingleAccountAndExpiry(t *testing.T) {
	r := newRig(t)
	const one = "A0bc-def_G1"
	const two = "A0bc-def_G2"
	const three = "A0bc-def_G3"
	send := func(id string) {
		t.Helper()
		w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"video","videoId":"` + id + `","note":"for school"}`})
		if w.Code != http.StatusOK {
			t.Fatalf("request: %d %s", w.Code, w.Body)
		}
	}
	for _, invalid := range []string{
		`{"kind":"video"}`,
		`{"kind":"video","videoId":"A0bc-def_G1&list=abc"}`,
		`{"kind":"video","videoId":"https://youtube.com/watch?v=A0bc-def_G1"}`,
		`{"kind":"video","videoId":"A0bc-def_G1","domain":"youtube.com"}`,
	} {
		w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: invalid})
		if w.Code != http.StatusBadRequest {
			t.Errorf("accepted %s", invalid)
		}
	}
	send(one)
	send(two)
	send(two)
	requests := r.s.Store.Requests(kidA)
	if len(requests) != 2 || requests[1].VideoID != one || requests[0].VideoID != two || requests[0].Domain != "" {
		t.Fatalf("expected duplicates grouped by exact ID, got %+v", requests)
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	if strings.Contains(b.send("GET", "/parent", nil, "").Body.String(), one) {
		t.Fatal("pass leaked before login")
	}
	b.login("2468")
	for _, lang := range []string{"en", "ka", "ru"} {
		page := b.send("GET", "/parent?lang="+lang, nil, "").Body.String()
		if !strings.Contains(page, "youtu.be/"+one) || !strings.Contains(page, T(lang, "video_15")) || strings.Contains(page, `value="allow"`) {
			t.Fatalf("video request failed to render in %s or offered a whole site", lang)
		}
	}
	answer := func(acct, id, ans string) string {
		w := b.send("POST", "/parent/request", url.Values{"csrf": {b.csrf()}, "a": {acct}, "id": {id}, "answer": {ans}, "lang": {"en"}}, self)
		return w.Header().Get("Location")
	}
	if !strings.Contains(answer("0", requests[0].ID, "allow"), "err=bad_input") {
		t.Fatal("approved a video as a domain")
	}
	if !strings.Contains(answer("1", requests[0].ID, "video15"), "err=req_gone") {
		t.Fatal("approved a sibling's request")
	}
	if !strings.Contains(answer("0", requests[0].ID, "video15"), "ok=req_done") {
		t.Fatal("could not grant video")
	}
	if !strings.Contains(answer("0", requests[0].ID, "video15"), "err=req_gone") {
		t.Fatal("replayed a request")
	}
	state := func(token string) State { return decodeState(t, r.do(req{path: "/v1/state", token: token})) }
	a := state(tokA)
	if !a.VideoRequests || a.VideoPass == nil || a.VideoPass.VideoID != two || a.VideoPass.Until != r.now.Add(15*time.Minute).UnixMilli() ||
		state(tokB).VideoPass != nil || len(a.Allow) != 0 || a.ExtraMin != 0 || r.saves != 0 {
		t.Fatalf("grant leaked or changed the account %+v", a)
	}
	if !strings.Contains(b.send("GET", "/parent", nil, "").Body.String(), `value="revoke-video"`) {
		t.Fatal("missing revoke button")
	}
	if !strings.Contains(answer("0", requests[1].ID, "video15"), "ok=req_done") || state(tokA).VideoPass.VideoID != one {
		t.Fatal("grant not replaced")
	}
	if !strings.Contains(answer("0", two, "revoke-video"), "err=req_gone") {
		t.Fatal("stale revoke affected new grant")
	}
	if !strings.Contains(answer("0", one, "revoke-video"), "ok=req_done") || state(tokA).VideoPass != nil {
		t.Fatal("revoke failed")
	}
	// P2-418: "End video permission" holds until tomorrow, so the same video cannot be asked for again today;
	// the second grant uses another video. (Before P2-418 this asked for one again and granted it.)
	if w := r.do(req{method: "POST", path: "/v1/request", token: tokA, body: `{"kind":"video","videoId":"` + one + `"}`}); !strings.Contains(w.Body.String(), `"refused":"revoked"`) || len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatalf("a revoked video came back the same day: %s", w.Body)
	}
	send(three)
	if !strings.Contains(answer("0", r.s.Store.Requests(kidA)[0].ID, "video15"), "ok=req_done") {
		t.Fatal("second grant failed")
	}
	r.now = r.now.Add(15*time.Minute - time.Millisecond)
	if state(tokA).VideoPass == nil {
		t.Fatal("expired early")
	}
	r.now = r.now.Add(time.Millisecond)
	if state(tokA).VideoPass != nil {
		t.Fatal("grant outlived its deadline")
	}
}

func TestVideoPINAndRevocation(t *testing.T) {
	r := newRig(t)
	grant := func(pin string) int {
		return r.do(req{method: "POST", path: "/v1/grant", token: tokA, body: `{"kind":"video","videoId":"A0bc-def_G1","pin":"` + pin + `"}`}).Code
	}
	acct := r.cfg.Accounts[0]
	if grant("1234") != http.StatusForbidden || r.s.videoPasses.active(acct, r.now) != nil {
		t.Fatal("wrong PIN accepted")
	}
	if grant("2468") != http.StatusOK || r.s.videoPasses.active(acct, r.now) == nil {
		t.Fatal("correct PIN grant failed")
	}
	// A browser that asked just before the approval, and is answered after it, must not take the pass away.
	for _, early := range []time.Duration{time.Millisecond, 5 * time.Second} {
		if p := r.s.videoPasses.active(acct, r.now.Add(-early)); p == nil || p.RemainingMS != videoDuration.Milliseconds() || r.s.videoPasses.active(acct, r.now) == nil {
			t.Fatalf("a request from %v before the approval ended the pass", early)
		}
	}
	if r.s.videoPasses.active(acct, r.now.Add(-time.Hour)) != nil || r.s.videoPasses.active(acct, r.now) != nil {
		t.Fatal("clock rollback revived grant")
	}
	if grant("2468") != http.StatusOK {
		t.Fatal("PIN grant failed")
	}
	acct.Token = tokB
	if r.s.videoPasses.active(acct, r.now) != nil {
		t.Fatal("new account token inherited grant")
	}
}
