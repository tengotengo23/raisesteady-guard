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
)

func TestStudyAccessAndPrivacy(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	set := func(action string) {
		b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "action": {action}, "study": {"on"}}, base)
	}
	turn := func(token string, version int, extra string, status int) string {
		t.Helper()
		body := fmt.Sprintf(`{"version":%d,"lang":"en","subject":"science"%s}`, version, extra)
		w := r.do(req{method: "POST", path: "/v1/study", token: token, body: body})
		if w.Code != status {
			t.Fatalf("wanted %d, received %d %s", status, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	turn(tokA, 1, "", 403)
	set("enable")
	ver := r.cfg.SettingsVersion
	turn(tokA, ver-1, "", 403)
	turn(tokB, ver, "", 403)
	turn(tokA, ver, `,"text":"sample"`, 403)
	turn(tokA, ver, `,"unknown":true`, 400)
	turn(tokA, ver, `,"flag":"free text"`, 400)
	for i := 0; i < 10; i++ {
		if !strings.Contains(turn(tokA, ver, "", 200), fmt.Sprintf(`"left":%d`, 9-i)) {
			t.Fatal("unexpected remaining count")
		}
	}
	if !strings.Contains(turn(tokA, ver, "", 200), `"limit"`) {
		t.Fatal("limit")
	}
	turn(tokA, ver, `,"flag":"danger"`, 200)
	used, counts := r.s.Store.StudyReport(kidA)
	if used != 10 || counts["science"] != 10 || counts["danger"] != 1 {
		t.Fatal("report")
	}
	if strings.Contains(r.do(req{path: "/v1/state", token: tokA}).Body.String(), "danger") {
		t.Fatal("concern leaked")
	}
	set("disable")
	used, counts = r.s.Store.StudyReport(kidA)
	if used != 10 || len(counts) != 0 {
		t.Fatal("erasure or quota")
	}
	set("enable")
	if !strings.Contains(turn(tokA, r.cfg.SettingsVersion, "", 200), `"limit"`) {
		t.Fatal("quota reset")
	}
	r.now = r.now.Add(30 * 24 * time.Hour)
	if state := r.s.studyStatus(r.cfg, 0, r.now); state == nil || state.Left != 3 || state.Online {
		t.Fatalf("expired trial %+v", state)
	}
	r.cfg.Accounts[0].BrowseMin = 0
	if r.s.studyStatus(r.cfg, 0, r.now) != nil {
		t.Fatal("browsing exhausted")
	}
	r.now = r.now.Add(8 * time.Hour)
	turn(tokA, r.cfg.SettingsVersion, "", 403)
}

func TestTeenStudyRequiresConsentAndSignedPeriod(t *testing.T) {
	r := newRig(t)
	old, host := TutorKey, TutorAccountURL
	defer func() { TutorKey, TutorAccountURL = old, host }()
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	TutorKey = base64.RawURLEncoding.EncodeToString(pub)
	TutorAccountURL = "https://family.invalid/guard-ai/"
	exp := fmt.Sprint(r.now.Add(time.Hour).Unix())
	token := func(prefix, domain string) string {
		body := domain + deviceCode(r.cfg.InstallID) + "/" + exp
		return prefix + exp + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(body)))
	}
	trial := token("T.", "guard-ai-trial-v1/")
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	set := func(index, pass, online string) {
		b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {index}, "action": {"enable"}, "study": {"on"}, "online": {online}, "pass": {pass}}, base)
	}
	set("0", trial, "on")
	if r.cfg.Accounts[0].StudyOnline {
		t.Fatal("child under 13")
	}
	set("1", trial, "")
	if st := r.s.studyStatus(r.cfg, 1, r.now); st == nil || st.Online {
		t.Fatal("missing consent")
	}
	set("1", trial, "on")
	if st := r.s.studyStatus(r.cfg, 1, r.now); st == nil || !st.Online || st.Limit != 10 {
		t.Fatalf("trial %+v", st)
	}
	r.cfg.TutorPass = strings.TrimPrefix(trial, "T.")
	if st := r.s.studyStatus(r.cfg, 1, r.now); st.Online || st.Limit > 10 {
		t.Fatal("trial promoted")
	}
	set("1", token("", "guard-ai-v1/"), "on")
	if st := r.s.studyStatus(r.cfg, 1, r.now); !st.Online || st.Limit != 30 {
		t.Fatal("paid")
	}
	// The loopback TLS fixture exercises both the wire format and revocation.
	// A remote question never gets into a local subject report.
	type wire struct {
		q    map[string]string
		path string
	}
	got := make(chan wire, 2)
	var revoked atomic.Bool
	var checks atomic.Int32
	relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var q map[string]string
		_ = json.NewDecoder(req.Body).Decode(&q)
		if req.URL.Path == "/guard-ai/permission" {
			checks.Add(1)
			if len(q) != 2 || q["code"] == "" || q["pass"] == "" {
				t.Error("permission included lesson data")
			}
			if revoked.Load() {
				w.WriteHeader(403)
			} else {
				w.WriteHeader(204)
			}
			return
		}
		got <- wire{q, req.URL.Path}
		if q["text"] == "gravity" {
			_, _ = w.Write([]byte(`{"flag":"fear"}`))
			return
		}
		_, _ = w.Write([]byte(`{"question":"Where could you test that prediction?"}`))
	}))
	defer relay.Close()
	TutorAccountURL = relay.URL + "/guard-ai/"
	originalTransport := http.DefaultTransport
	http.DefaultTransport = relay.Client().Transport
	defer func() { http.DefaultTransport = originalTransport }()
	post := func(text string) string {
		payload := fmt.Sprintf(`{"version":%d,"lang":"en","subject":"science","text":"%s","previous":"untrusted previous"}`, r.cfg.SettingsVersion, text)
		w := r.do(req{method: "POST", path: "/v1/study", token: tokB, body: payload})
		if w.Code != 200 {
			t.Fatalf("study status %d", w.Code)
		}
		return w.Body.String()
	}
	if !strings.Contains(post("First request"), "prediction") {
		t.Fatal("missing online question")
	}
	msg := <-got
	if len(msg.q) != 7 || msg.q["band"] != "13-15" || msg.q["code"] != deviceCode(r.cfg.InstallID) || msg.q["text"] != "science" || msg.q["previous"] != "" || msg.path != "/guard-ai/lesson" {
		t.Fatal("unexpected request data")
	}
	if !strings.Contains(post("Second request about gravity"), "fear") {
		t.Fatal("missing concern")
	}
	if _, counts := r.s.Store.StudyReport(kidB); counts["fear"] != 1 {
		t.Fatal("missing parent guidance")
	}
	<-got
	revoked.Store(true)
	post("Must stay on device")
	if checks.Load() != 3 || len(got) != 0 {
		t.Fatal("a revoked credential sent lesson text")
	}
	r.now = r.now.Add(time.Hour)
	if st := r.s.studyStatus(r.cfg, 1, r.now); st.Online || st.Limit != 10 || !tutorActive(r.cfg, 1, r.now) {
		t.Fatal("local fallback")
	}
}

// After trouble on the way Guard waits two minutes before it sends another question, and children get a hint from this
// computer at once (P2-418). A refusal is no trouble: the next question asks for permission again, with the code and
// pass alone. test/desktop.test.mjs in the service runs the same rules against the real service.
func TestRestAfterTroubleOnTheWay(t *testing.T) {
	r := newRig(t)
	oldKey, host, transport := TutorKey, TutorAccountURL, http.DefaultTransport
	defer func() { TutorKey, TutorAccountURL, http.DefaultTransport = oldKey, host, transport }()
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	TutorKey = base64.RawURLEncoding.EncodeToString(pub)
	sign := func(days int) string {
		exp := fmt.Sprint(r.now.Add(time.Duration(days) * 24 * time.Hour).Unix())
		return exp + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte("guard-ai-v1/"+deviceCode(r.cfg.InstallID)+"/"+exp)))
	}
	var permission, lesson atomic.Int32
	var body atomic.Value
	var permissions, lessons atomic.Int32
	relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if strings.HasSuffix(req.URL.Path, "/permission") {
			permissions.Add(1)
			w.WriteHeader(int(permission.Load()))
			return
		}
		lessons.Add(1)
		w.WriteHeader(int(lesson.Load()))
		_, _ = w.Write([]byte(body.Load().(string)))
	}))
	defer relay.Close()
	TutorAccountURL, http.DefaultTransport = relay.URL+"/guard-ai/", relay.Client().Transport
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	enable := func(pass string) {
		b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {"1"}, "action": {"enable"}, "study": {"on"}, "online": {"on"}, "pass": {pass}}, base)
		if r.cfg.TutorPass != pass || !r.cfg.Accounts[1].StudyOnline {
			t.Fatal("the pass or the permission was not saved")
		}
	}
	enable(sign(20))
	const good = `{"question":"Which part would you check first?"}`
	fine := func() { permission.Store(204); lesson.Store(200); body.Store(good) }
	// ask sends one question. It reports whether the child saw the online hint and how many requests of each kind left.
	ask := func(name string, online bool, wantPermissions, wantLessons int32) {
		t.Helper()
		p, l := permissions.Load(), lessons.Load()
		w := r.do(req{method: "POST", path: "/v1/study", token: tokB,
			body: fmt.Sprintf(`{"version":%d,"lang":"en","subject":"science","text":"Why does ice float?"}`, r.cfg.SettingsVersion)})
		if w.Code != 200 || strings.Contains(w.Body.String(), "Which part") != online {
			t.Fatalf("%s: %d %s", name, w.Code, w.Body.String())
		}
		if p, l = permissions.Load()-p, lessons.Load()-l; p != wantPermissions || l != wantLessons {
			t.Fatalf("%s: %d permission and %d lesson requests, wanted %d and %d", name, p, l, wantPermissions, wantLessons)
		}
	}
	later := func(d time.Duration) { r.now = r.now.Add(d) }
	tomorrow := func() { later(24 * time.Hour); b.login("2468") } // a day has 30 questions

	fine()
	ask("all is well", true, 1, 1)

	// Trouble with the permission: the question itself never leaves, and nothing leaves for two minutes.
	for _, code := range []int32{400, 404, 429, 500, 502, 503} {
		permission.Store(code)
		ask(fmt.Sprint("permission ", code), false, 1, 0)
		fine()
		later(119 * time.Second)
		ask(fmt.Sprint("resting after ", code), false, 0, 0)
		later(2 * time.Second)
		ask(fmt.Sprint("rested after ", code), true, 1, 1)
		later(time.Minute)
	}
	// Trouble with the lesson, or an answer that Guard cannot use.
	tomorrow()
	for _, c := range []struct {
		code int32
		body string
	}{{400, ""}, {413, ""}, {500, ""}, {503, ""}, {200, "<html>"}, {200, `{"question":""}`}, {200, `{"flag":"praise"}`},
		{200, `{"question":"` + strings.Repeat("a", 241) + `"}`}} {
		fine()
		lesson.Store(c.code)
		body.Store(c.body)
		ask(fmt.Sprint("lesson ", c.code, c.body), false, 1, 1)
		fine()
		ask("resting after the lesson", false, 0, 0)
		later(3 * time.Minute)
		ask("rested after the lesson", true, 1, 1)
		later(time.Minute)
	}

	// A refusal and a spent family limit are clear answers: no rest, and permission is asked for each time.
	tomorrow()
	permission.Store(403)
	ask("refused", false, 1, 0)
	ask("refused again", false, 1, 0)
	fine()
	ask("allowed again", true, 1, 1)
	lesson.Store(429)
	ask("the family's questions are used up", false, 1, 1)
	fine()
	ask("a new day", true, 1, 1)

	// A clock that was set back cannot make the rest longer.
	permission.Store(503)
	ask("trouble before the clock changes", false, 1, 0)
	fine()
	later(-time.Hour)
	ask("the clock was set back", true, 1, 1)
	later(time.Hour)

	// A confirmed check by the parent ends the rest at once; one that fails does not.
	permission.Store(503)
	ask("trouble before the parent asks", false, 1, 0)
	check := func() {
		b.send("POST", "/parent/tutor-check", url.Values{"csrf": {b.csrf()}, "a": {"1"}, "lang": {"en"}}, base)
	}
	check()
	ask("the parent's check failed too", false, 0, 0)
	fine()
	check()
	ask("the parent's check was confirmed", true, 1, 1)

	// A new pass starts afresh.
	permission.Store(503)
	ask("trouble with the old pass", false, 1, 0)
	fine()
	enable(sign(30))
	ask("a new pass", true, 1, 1)

	// No connection at all.
	relay.CloseClientConnections()
	relay.Close()
	ask("no connection", false, 0, 0)
	if !r.s.rest.on(r.cfg.TutorPass, r.now) {
		t.Fatal("no rest after a lost connection")
	}
}
