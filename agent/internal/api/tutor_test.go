package api

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestTutorConsentAndScope(t *testing.T) {
	r := newRig(t)
	old := TutorKey
	defer func() { TutorKey = old }()
	TutorKey = "preview"
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	post := func(body, tok string, code int) string {
		t.Helper()
		res := r.do(req{method: "POST", path: "/v1/tutor", body: body, token: tok})
		if res.Code != code {
			t.Fatalf("%s got %d, expected %d", body, res.Code, code)
		}
		return res.Body.String()
	}
	const plan = `{"skill":"subtract","event":"plan"}`
	post(plan, tokA, 403)
	post(plan, "", 401)
	b.login("2468")
	change := func(csrf, action string) {
		b.send("POST", "/parent/tutor", url.Values{"csrf": {csrf}, "a": {"0"}, "action": {action}}, base)
	}
	change("wrong", "enable")
	post(plan, tokA, 403)
	change(b.csrf(), "enable")
	post(plan, tokA, 200)
	post(plan, tokB, 403)
	post(`{"skill":"equation","event":"first"}`, tokA, 403)
	post(`{"skill":"subtract","event":"first","answer":20}`, tokA, 400)
	post(`{"skill":"subtract","event":"message"}`, tokA, 400)
	post(`{"skill":"subtract","event":"hinted"}`, tokA, 200)
	post(`{"skill":"subtract","event":"retry"}`, tokA, 200)
	if !strings.Contains(post(plan, tokA, 200), `"mode":"steps"`) {
		t.Fatal("did not adjust")
	}
	page := b.send("GET", "/parent?lang=en", nil, "").Body.String()
	if !strings.Contains(page, "Subtraction") || !strings.Contains(page, "0 / 1") {
		t.Fatal("no local report")
	}
	r.now = r.now.Add(24 * time.Hour)
	if !strings.Contains(post(plan, tokA, 200), `"review":true`) {
		t.Fatal("no later check")
	}
	r.now = r.now.Add(8 * time.Hour)
	post(plan, tokA, 403)
	r.now = r.now.Add(-8 * time.Hour)
	b.login("2468")
	state := func(tok string) string { return r.do(req{path: "/v1/state", token: tok}).Body.String() }
	if strings.Contains(state(tokA), "lessonsErased") {
		t.Fatal("an erasure before the parent asked for one")
	}
	change(b.csrf(), "disable")
	post(plan, tokA, 403)
	if p := r.s.Store.Tutor(kidA, "subtract", "plan"); p.Checks != 0 {
		t.Fatal("not erased")
	}
	// The child's browser learns the moment, to clear its own list of solved examples; other children do not.
	if want := fmt.Sprintf(`"lessonsErased":%d,`, r.now.Unix()); !strings.Contains(state(tokA), want) || strings.Contains(state(tokB), "lessonsErased") {
		t.Fatal("the browser is not told about the erasure")
	}
}

func TestFamilyInterop(t *testing.T) {
	if os.Getenv("KG_FIXTURE_KEY") == "" {
		t.Skip("run from guard-ai tests")
	}
	old := TutorKey
	defer func() { TutorKey = old }()
	TutorKey = os.Getenv("KG_FIXTURE_KEY")
	r := newRig(t)
	r.cfg.TutorPass = os.Getenv("KG_FIXTURE_PASS")
	if _, ok := passExpiry(r.cfg, time.Now()); !ok {
		t.Fatal("expected a valid family pass")
	}
}

func TestTutorSignedPass(t *testing.T) {
	r := newRig(t)
	old := TutorKey
	defer func() { TutorKey = old }()
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	TutorKey = base64.RawURLEncoding.EncodeToString(pub)
	exp := fmt.Sprint(r.now.Add(time.Hour).Unix())
	msg := "guard-ai-v1/" + deviceCode(r.cfg.InstallID) + "/" + exp
	pass := exp + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, []byte(msg)))
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	enable := func(p string) {
		b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "pass": {p}, "action": {"enable"}}, base)
	}
	enable("preview")
	if r.cfg.Accounts[0].TutorEnabled {
		t.Fatal("preview accepted")
	}
	enable(pass)
	state := r.do(req{path: "/v1/state", token: tokA})
	if !strings.Contains(state.Body.String(), `"tutor":true`) || strings.Contains(state.Body.String(), pass) {
		t.Fatal("state scope")
	}
	if tutorActive(r.cfg, 1, r.now) || tutorActive(r.cfg, 0, r.now.Add(time.Hour)) {
		t.Fatal("wrong scope or time")
	}
	c := r.cfg.Clone()
	c.InstallID = "other"
	if tutorActive(c, 0, r.now) {
		t.Fatal("wrong device")
	}
	c = r.cfg.Clone()
	c.TutorPass = "1" + pass
	if tutorActive(c, 0, r.now) {
		t.Fatal("tampering")
	}
}
