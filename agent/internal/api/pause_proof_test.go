package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestPauseProof(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	r.cfg.Accounts[0].PauseUntil = r.now.Add(time.Hour).Format(time.RFC3339)
	r.cfg.Accounts[0].PauseRevision = 4
	report := func(id, ack int) {
		body := fmt.Sprintf(`{"browser":"chrome","extensionVersion":"0.9.0","profile":"%032x","pauseAck":%d}`, id, ack)
		resp := r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: body})
		if !strings.Contains(resp.Body.String(), `"pauseRevision":4`) {
			t.Fatal("no revision")
		}
	}
	check := func(want string) {
		t.Helper()
		body := b.send("GET", "/parent?lang=en", nil, "").Body.String()
		if !strings.Contains(body, want) {
			t.Fatal("missing state", want)
		}
	}
	report(1, 0)
	report(2, 4)
	check("Waiting for browser confirmation")
	report(1, -4)
	check("could not apply")
	report(1, 4)
	check("confirmed by 2")
	r.cfg.Accounts[0].PauseUntil = r.now.Add(-time.Minute).Format(time.RFC3339)
	check("Pause expired")
}
