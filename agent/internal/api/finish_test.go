package api

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

func finishRig(t *testing.T) *rig {
	r := newRig(t)
	r.setSettings(0, func(s *core.Settings) {
		s.BrowseMin = 5
		s.VideoMin = 10
		s.Bedtime = core.Bedtime{Start: "20:00", End: "07:00"}
	})
	for i := 0; i < 5; i++ {
		r.now = r.now.Add(time.Minute)
		r.s.Store.AddUsage(kidA, store.Usage{Browser: "chrome", BrowseSec: 60})
	}
	return r
}

func TestFinishSequence(t *testing.T) {
	r := finishRig(t)
	day := store.DayKey(r.now)
	state := func() State { return decodeState(t, r.do(req{path: "/v1/state", token: tokA})) }
	add := func(minutes int, pin string, want int) {
		t.Helper()
		w := r.do(req{method: "POST", path: "/v1/grant", token: tokA, body: fmt.Sprintf(`{"kind":"finish","pin":"%s","minutes":%d,"day":"%s"}`, pin, minutes, day)})
		if w.Code != want {
			t.Fatalf("step %d got %d want %d, %s", minutes, w.Code, want, w.Body)
		}
	}
	if state().Finish.Next != 5 || state().Finish.Self {
		t.Fatal("first offer must require a parent")
	}
	add(5, "", 403)
	add(3, "2468", 409)
	add(5, "2468", 200)
	add(5, "2468", 409)
	add(3, "2468", 409)
	if state().ExtraMin != 0 || state().Finish.Until != r.now.Add(5*time.Minute).UnixMilli() {
		t.Fatal("deadline")
	}
	r.setSettings(0, func(s *core.Settings) { s.FinishSelf = true })
	r.now = r.now.Add(5 * time.Minute)
	if state().Finish.Next != 3 {
		t.Fatal(state().Finish)
	}
	add(3, "", 200)
	r.now = r.now.Add(3 * time.Minute)
	if state().Finish.Next != 1 {
		t.Fatal(state().Finish)
	}
	add(1, "", 200)
	r.now = r.now.Add(time.Minute)
	add(1, "", 409)
	if f := state().Finish; f.Used != 3 || f.Next != 0 || f.Until != 0 {
		t.Fatal(f)
	}
	if f := r.s.Store.Today(kidB); f.FinishStep != 0 {
		t.Fatal(f)
	}
	r.now = r.now.AddDate(0, 0, 1)
	if f := state().Finish; f.Used != 0 || f.Next != 0 {
		t.Fatal(f)
	}
	add(5, "", 409)
}

func TestFinishBedtimeAndRequests(t *testing.T) {
	r := finishRig(t)
	r.now = time.Date(2026, 11, 6, 21, 29, 38, 0, time.Local) // Friday uses weekend bedtime.
	r.setSettings(0, func(s *core.Settings) {
		s.Weekend = core.DayRule{On: true, BrowseMin: 30, VideoMin: 20, Bedtime: core.Bedtime{Start: "21:30", End: "08:30"}}
	})
	for i := 0; i < 5; i++ {
		r.s.Store.AddUsage(kidA, store.Usage{Browser: fmt.Sprint(i), BrowseSec: 60})
	}
	r.s.Store.AddRequest(kidA, "time", "", "")
	id := r.s.Store.Requests(kidA)[0].ID
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	html := b.send("GET", "/parent?lang=en", nil, "").Body.String()
	if !strings.Contains(html, `value="finish-5"`) || !strings.Contains(html, "Until the next limit") {
		t.Fatal("missing short offer")
	}
	answer := func(n string) string {
		w := b.send("POST", "/parent/request", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "answer": {"finish-" + n}, "day": {store.DayKey(r.now)}, "id": {id}}, base)
		return w.Header().Get("Location")
	}
	if !strings.Contains(answer("3"), "err=finishGone") || len(r.s.Store.Requests(kidA)) != 1 {
		t.Fatal("stale answer consumed request")
	}
	if !strings.Contains(answer("5"), "ok=req_done") || len(r.s.Store.Requests(kidA)) != 0 {
		t.Fatal("request not accepted")
	}
	st := decodeState(t, r.do(req{path: "/v1/state", token: tokA}))
	if st.Finish.Until != r.now.Add(22*time.Second).UnixMilli() {
		t.Fatal(st.Finish)
	}
	r.now = r.now.Add(22 * time.Second)
	st = decodeState(t, r.do(req{path: "/v1/state", token: tokA}))
	if !st.BedtimeActive || st.Finish.Until != 0 || st.Finish.Next != 0 {
		t.Fatal("must stop at bedtime")
	}
	if r.s.startFinish(r.cfg.Accounts[0], st.Day, 3, false, "") {
		t.Fatal("no bedtime override")
	}
}

func TestFinishRespectsPauseAndHomework(t *testing.T) {
	r := finishRig(t)
	a := r.cfg.Accounts[0]
	day := store.DayKey(r.now)
	a.FinishSelf = true
	a.PauseUntil = r.now.Add(time.Minute).Format(time.RFC3339)
	if r.s.Store.StartFinish(a, day, 5, true, "") {
		t.Fatal("pause")
	}
	a.PauseUntil = ""
	a.Homework = core.Window{On: true, Start: "15:05", End: "18:00"}
	if r.s.Store.StartFinish(a, day, 5, true, "") {
		t.Fatal("homework")
	}
	a.Homework.Start = "15:07"
	if !r.s.Store.StartFinish(a, day, 5, true, "") || r.s.Store.Today(kidA).FinishUntil != r.now.Add(2*time.Minute).UnixMilli() {
		t.Fatal("upcoming homework")
	}
	a.FinishSelf = false
	if r.s.Store.Today(kidA).Finish(a, r.now).Until != 0 {
		t.Fatal("revoked child permission")
	}
}
