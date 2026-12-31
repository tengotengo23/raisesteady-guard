package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/update"
)

// The whole way from the PIN to the first online hint and back (P2-418). This side is the real desktop code. The
// other end is the real account and lesson service: its own test starts it, moves the levers of a made-up world (two
// families, a payment company, an AI model) and runs this one. Between the two stands a small TLS gateway that
// writes down everything that leaves this computer. Skipped when the service is not there.

const (
	kidC      = "S-1-5-21-1-2-3-1003"
	askEn     = "Why is a door easier to push far from the marmalade hinge?"
	otherCode = "eeeeeeeeeeeeeeeeeeee"
)

var tokC = strings.Repeat("c3", 32)

type sent struct { // one request that left this computer
	path    string
	headers []string
	body    map[string]string
	bytes   int
}

type world struct { // an answer from the levers
	Status               int
	Location, Pass, Text string
	Tables, Error        string
	Used, Places         int
	Minute               int64
	Prompts              []string
}

type told struct { // what the child's page gets
	studyAnswer
	code int
	took time.Duration
}

type gateway func(http.ResponseWriter, *http.Request) bool // true: the gateway answered by itself

type journey struct {
	t      *testing.T
	r      *rig
	b      *browser
	levers string
	desk   string      // where the desktop's own web server listens
	child  http.Client // the browser of a child
	mu     sync.Mutex
	out    []sent
	gate   gateway
	ip     string
	report strings.Builder
}

func (j *journey) pull(lever string, args map[string]any) (w world) {
	j.t.Helper()
	if args == nil {
		args = map[string]any{}
	}
	args["do"] = lever
	body, _ := json.Marshal(args)
	c := http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 30 * time.Second}
	res, err := c.Post(j.levers, "application/json", bytes.NewReader(body))
	if err != nil {
		j.t.Fatal(err)
	}
	defer res.Body.Close()
	if err := json.NewDecoder(res.Body).Decode(&w); err != nil || res.StatusCode != 200 {
		j.t.Fatalf("lever %s: %d %v %s", lever, res.StatusCode, err, w.Error)
	}
	return w
}

// account opens the first family's account page and looks for sentences that the parent reads there.
func (j *journey) account(t *testing.T, wanted ...string) {
	t.Helper()
	w := j.pull("page", map[string]any{"who": "first"})
	for _, s := range wanted {
		if w.Status != 200 || !strings.Contains(w.Text, s) {
			t.Errorf("the account page (%d) does not say %q", w.Status, s)
		}
	}
}

// wait moves the clock of this computer and of the service together.
func (j *journey) wait(d time.Duration) {
	j.r.now = j.r.now.Add(d)
	j.pull("clock", map[string]any{"at": j.r.now.Unix()})
}

func (j *journey) at(g gateway) { j.mu.Lock(); j.gate = g; j.mu.Unlock() }
func (j *journey) count() int   { j.mu.Lock(); defer j.mu.Unlock(); return len(j.out) }

// since names what left after the n-th request, such as "permission lesson".
func (j *journey) since(n int) string {
	j.mu.Lock()
	defer j.mu.Unlock()
	var names []string
	for _, s := range j.out[n:] {
		names = append(names, strings.TrimPrefix(s.path, "/guard-ai/"))
	}
	return strings.Join(names, " ")
}

// page opens the parent page for one child. The parent's session lasts ten minutes, then the PIN is due again.
func (j *journey) page(child string) string {
	get := func() string { return j.b.send("GET", "/parent?lang=en&a="+child, nil, "").Body.String() }
	html := get()
	if !csrfRe.MatchString(html) {
		j.b.login("2468")
		html = get()
	}
	return html
}

func (j *journey) press(path, child string, form url.Values) string {
	form.Set("csrf", csrfRe.FindStringSubmatch(j.page(child))[1])
	form.Set("a", child)
	form.Set("lang", "en")
	return j.b.send("POST", path, form, base).Header().Get("Location")
}

// allow saves the Guard AI settings of one child.
func (j *journey) allow(child string, study, online bool, pass string) string {
	form := url.Values{"action": {"enable"}, "pass": {pass}}
	if study {
		form.Set("study", "on")
	}
	if online {
		form.Set("online", "on")
	}
	return j.press("/parent/tutor", child, form)
}

func (j *journey) band(child, band string) string {
	return j.press("/parent/save", child, url.Values{"band": {band}, "browseMin": {"600"}, "videoMin": {"60"}, "bedStart": {"00:00"}, "bedEnd": {"00:00"}, "learningSettings": {"1"}})
}

func (j *journey) study(token string) *studyStatus {
	return decodeState(j.t, j.r.do(req{path: "/v1/state", token: token})).Study
}

func (j *journey) turn(token string, q studyTurn) told {
	q.Version = j.r.s.Config().SettingsVersion
	if q.Subject == "" {
		q.Subject = "science"
	}
	if q.Lang == "" {
		q.Lang = "en"
	}
	body, _ := json.Marshal(q)
	hr, _ := http.NewRequest("POST", "http://"+j.desk+"/v1/study", bytes.NewReader(body))
	hr.Host = "127.0.0.1:47615"
	hr.Header.Set("X-KG-Token", token)
	hr.Header.Set("Content-Type", "application/json")
	start := time.Now()
	res, err := j.child.Do(hr)
	if err != nil {
		return told{took: time.Since(start)} // the child reads "I can't reach Guard"
	}
	defer res.Body.Close()
	a := told{code: res.StatusCode}
	_ = json.NewDecoder(res.Body).Decode(&a.studyAnswer)
	a.took = time.Since(start)
	return a
}

// online: the child got a hint from the service. local: the child's page now shows one of its own.
func (a told) online() bool { return a.code == 200 && a.Question != "" && a.Flag == "" }
func (a told) local() bool  { return a.code == 200 && a.Question == "" && a.Flag == "" }

func TestOnlineHintJourney(t *testing.T) {
	service := os.Getenv("KG_JOURNEY_SERVICE")
	if service == "" {
		t.Skip("run from guard-ai tests")
	}
	target, err := url.Parse(service)
	if err != nil || target.Hostname() != "127.0.0.1" {
		t.Fatal("the service must be on this computer")
	}
	r := newRig(t)
	j := &journey{t: t, r: r, levers: os.Getenv("KG_JOURNEY_CONTROL"), ip: "198.51.100.1",
		b: &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}}

	// The gateway: the headers nginx sets, nothing else, and a record of what this computer sent.
	proxy := &httputil.ReverseProxy{Transport: &http.Transport{}, ErrorLog: log.New(io.Discard, "", 0), Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(target)
		p.Out.Host = p.In.Host
		p.Out.Header.Set("X-Forwarded-Proto", "https")
		j.mu.Lock()
		p.Out.Header.Set("X-Real-IP", j.ip)
		j.mu.Unlock()
	}}
	front := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(q.Body, 8<<10))
		q.Body = io.NopCloser(bytes.NewReader(body))
		s := sent{path: q.URL.Path, bytes: len(body)}
		_ = json.Unmarshal(body, &s.body)
		for name := range q.Header {
			s.headers = append(s.headers, name)
		}
		slices.Sort(s.headers)
		j.mu.Lock()
		j.out = append(j.out, s)
		gate := j.gate
		j.mu.Unlock()
		if gate == nil || !gate(w, q) {
			proxy.ServeHTTP(w, q)
		}
	}))
	front.Config.ErrorLog = log.New(io.Discard, "", 0)
	front.StartTLS()
	defer front.Close()
	key, address, transport := TutorKey, TutorAccountURL, http.DefaultTransport
	defer func() { TutorKey, TutorAccountURL, http.DefaultTransport = key, address, transport }()
	TutorKey, TutorAccountURL, http.DefaultTransport = os.Getenv("KG_FIXTURE_KEY"), front.URL+"/guard-ai/", front.Client().Transport

	// One computer, three children: Ana is ten, Luka fourteen, Nino sixteen.
	d, _ := core.LoadData()
	r.cfg.InstallID = "journey-computer"
	r.cfg.Accounts = nil
	for _, c := range []struct{ sid, name, token, band string }{{kidA, "Ana", tokA, "9-12"}, {kidB, "Luka", tokB, "13-15"}, {kidC, "Nino", tokC, "16-17"}} {
		b, _ := d.Bands.Get(c.band)
		st := core.SettingsForBand(b)
		st.Bedtime = core.Bedtime{Start: "00:00", End: "00:00"}
		r.cfg.Accounts = append(r.cfg.Accounts, core.Account{SID: c.sid, Name: c.name, Token: c.token, Settings: st})
	}
	r.s.Update = func() update.Status { return update.Status{Version: "0.9.0"} }
	r.s.Browsers = func() (all []BrowserStatus) {
		for _, sid := range []string{kidA, kidB, kidC} {
			all = append(all, BrowserStatus{Name: "Google Chrome", State: "active", ExtensionVersion: "0.9.0", SID: sid})
		}
		return all
	}
	r.now = time.Date(2026, 11, 3, 12, 0, 0, 0, time.UTC)
	j.wait(0)
	// The children ask through the desktop's own web server, with its real time limits. The browser waits 18.5 seconds.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	desk := r.s.HTTPServer()
	go desk.Serve(ln)
	defer desk.Close()
	j.desk, j.child = ln.Addr().String(), http.Client{Transport: &http.Transport{}, Timeout: 18500 * time.Millisecond}
	code := deviceCode(r.cfg.InstallID)
	var passes []string // every pass this family was given
	step := func(name string, f func(t *testing.T)) {
		t.Run(name, func(t *testing.T) {
			outerJ, outerB := j.t, j.b.t
			j.t, j.b.t = t, t
			defer func() { j.at(nil); j.t, j.b.t = outerJ, outerB }()
			f(t)
		})
	}
	ask := func() told { return j.turn(tokB, studyTurn{Text: askEn}) }
	// ready presses "Ask RaiseSteady now" for Luka and returns the page.
	ready := func() string {
		j.press("/parent/tutor-check", "1", url.Values{})
		return j.page("1")
	}
	shows := func(t *testing.T, html, key string, args ...any) {
		t.Helper()
		want := T("en", key)
		if len(args) > 0 {
			want = tf("en", key, args...)
		}
		if !strings.Contains(html, want) {
			got := regexp.MustCompile(`(?s)<ul class="ready-list">.*?</ul>`).FindString(html)
			t.Errorf("the parent page does not say %s:\n  %s\nbut:\n%s", key, want, regexp.MustCompile(`\s+`).ReplaceAllString(regexp.MustCompile(`<[^>]*>`).ReplaceAllString(got, " "), " "))
		}
	}

	step("01 the PIN comes first", func(t *testing.T) {
		if html := j.b.send("GET", "/parent?lang=en&a=1", nil, "").Body.String(); strings.Contains(html, code) || strings.Contains(html, "/parent/tutor") {
			t.Fatal("the computer code or the settings show without the PIN")
		}
		if loc := j.b.login("1111").Header().Get("Location"); !strings.Contains(loc, "err=wrong_pin") {
			t.Fatalf("a wrong PIN: %s", loc)
		}
		if j.b.send("POST", "/parent/tutor", url.Values{"a": {"1"}, "action": {"enable"}}, base); r.s.Config().Accounts[1].TutorEnabled {
			t.Fatal("settings changed without the PIN")
		}
		if html := j.page("1"); !strings.Contains(html, "<code>"+code+"</code>") {
			t.Fatal("no computer code after the PIN")
		}
	})

	step("02 free practice sends nothing", func(t *testing.T) {
		j.allow("1", false, false, "")
		for _, event := range []string{"plan", "guided", "first"} {
			if w := r.do(req{method: "POST", path: "/v1/tutor", token: tokB, body: `{"skill":"brackets","event":"` + event + `"}`}); w.Code != 200 {
				t.Fatalf("practice, %s: %d", event, w.Code)
			}
		}
		html := j.page("1")
		shows(t, html, "ready_practice_ok", 2)
		shows(t, html, "ready_pass_none", code)
		if j.study(tokB) != nil || j.count() != 0 {
			t.Fatalf("study help is on, or something left the computer: %s", j.since(0))
		}
	})

	step("03 the computer code gives one family a pass", func(t *testing.T) {
		if w := j.pull("trial", map[string]any{"who": "first", "code": code}); w.Status != 303 {
			t.Fatalf("trial: %d %s", w.Status, w.Text)
		}
		if w := j.pull("trial", map[string]any{"who": "first", "code": code}); w.Status != 409 {
			t.Errorf("a second trial: %d", w.Status)
		}
		w := j.pull("pass", map[string]any{"who": "first", "code": code})
		if w.Status != 200 || !strings.HasPrefix(w.Pass, "T.") {
			t.Fatalf("pass: %d %s", w.Status, w.Text)
		}
		passes = append(passes, w.Pass)
		// Another family cannot use this computer's code, with a trial of its own or without.
		if w := j.pull("trial", map[string]any{"who": "second", "code": code}); w.Status != 400 {
			t.Errorf("another family's trial with this code: %d", w.Status)
		}
		j.pull("trial", map[string]any{"who": "second", "code": otherCode})
		if w := j.pull("pass", map[string]any{"who": "second", "code": code}); w.Status != 400 || w.Pass != "" {
			t.Errorf("another family's pass for this computer: %d", w.Status)
		}
	})

	step("04 the parent chooses one teen", func(t *testing.T) {
		other := j.pull("pass", map[string]any{"who": "second", "code": otherCode}).Pass
		if loc := j.allow("1", true, true, other); !strings.Contains(loc, "err=passInvalid") || r.s.Config().TutorPass != "" {
			t.Errorf("a pass made for another computer: %s", loc)
		}
		if loc := j.allow("1", true, true, passes[0]); !strings.Contains(loc, "ok=saved") {
			t.Fatalf("the family's own pass: %s", loc)
		}
		if s := j.study(tokB); s == nil || !s.Online || s.Limit != 10 {
			t.Fatalf("Luka: %+v", s)
		}
		if j.study(tokA) != nil || j.study(tokC) != nil {
			t.Error("another child got study help too")
		}
		for _, token := range []string{tokA, tokC} {
			if a := j.turn(token, studyTurn{Text: askEn}); a.code != 403 {
				t.Errorf("a question from a child without permission: %d", a.code)
			}
		}
		if j.count() != 0 {
			t.Errorf("something left the computer: %s", j.since(0))
		}
	})

	step("05 readiness sends the code and the pass, never a lesson", func(t *testing.T) {
		html := j.page("1")
		shows(t, html, "ready_check_new")
		shows(t, html, "ready_local", "Luka")
		if j.count() != 0 {
			t.Fatal("opening the page asked RaiseSteady")
		}
		html = ready()
		shows(t, html, "ready_check_yes", "12:00")
		shows(t, html, "ready_yes", "Luka")
		if j.since(0) != "permission" {
			t.Fatalf("sent: %s", j.since(0))
		}
		if b := j.out[0].body; len(b) != 2 || b["code"] != code || b["pass"] != passes[0] {
			t.Errorf("the question about this computer held more than the code and the pass: %d fields", len(b))
		}
		j.wait(11 * time.Minute)
		if html = j.page("1"); strings.Contains(html, tf("en", "ready_yes", "Luka")) {
			t.Error("a confirmation older than ten minutes still counts")
		}
		shows(t, html, "ready_check_new")
	})

	step("06 the first hint, in three languages", func(t *testing.T) {
		script := map[string]*regexp.Regexp{"en": regexp.MustCompile(`[a-z]`), "ka": regexp.MustCompile(`\p{Georgian}`), "ru": regexp.MustCompile(`\p{Cyrillic}`)}
		texts := map[string]string{"en": askEn, "ka": "რატომ იხსნება კარი უფრო ადვილად სახელურთან?", "ru": "Почему дверь легче открыть у ручки, а не у петель?"}
		previous := ""
		for _, lang := range []string{"en", "ka", "ru"} {
			n := j.count()
			a := j.turn(tokB, studyTurn{Lang: lang, Text: texts[lang], Previous: previous})
			if !a.online() || !script[lang].MatchString(a.Question) {
				t.Fatalf("%s: %+v", lang, a)
			}
			if j.since(n) != "permission lesson" {
				t.Errorf("%s: sent %s", lang, j.since(n))
			}
			lesson := j.out[n+1].body
			want := map[string]string{"code": code, "pass": passes[0], "band": "13-15", "subject": "science", "lang": lang, "text": "lever", "previous": previous}
			for k, v := range want {
				if lesson[k] != v {
					t.Errorf("%s: %s is not what the child's page gave", lang, k)
				}
			}
			if len(lesson) != len(want) {
				t.Errorf("%s: %d fields left the computer, not %d", lang, len(lesson), len(want))
			}
			previous = a.Question
		}
		w := j.pull("seen", nil)
		if w.Used != 3 || len(w.Prompts) != 3 {
			t.Errorf("%d shared questions, %d questions to the model", w.Used, len(w.Prompts))
		}
		j.account(t, "Online questions used today: 3 of 10.", "Connected computers: 1. Places used: 1 of 5.")
		for _, p := range w.Prompts {
			for _, secret := range []string{code, passes[0], "Luka", kidB, tokB, "example.invalid"} {
				if strings.Contains(p, secret) {
					t.Error("the model got more than the question")
				}
			}
		}
		// The page stops a worrying question itself: only its kind is counted, on this computer.
		n := j.count()
		if a := j.turn(tokB, studyTurn{Flag: "fear"}); a.code != 200 || a.Flag != "fear" || j.count() != n {
			t.Errorf("a stopped question: %+v, sent %s", a, j.since(n))
		}
		if a := j.turn(tokB, studyTurn{Flag: "fear", Text: askEn}); a.code != 403 || j.count() != n {
			t.Errorf("a stopped question with its text: %+v, sent %s", a, j.since(n))
		}
		shows(t, j.page("1"), "study_fear")
		// A request the page missed is stopped by the service: no model, no shared question used.
		if a := j.turn(tokB, studyTurn{Text: "Please do my homework"}); a.Flag != "shortcut" || a.Question != "" {
			t.Errorf("a request for finished work: %+v", a)
		}
		if w := j.pull("seen", nil); w.Used != 3 || len(w.Prompts) != 3 {
			t.Errorf("a stopped question used a shared question or the model: %d, %d", w.Used, len(w.Prompts))
		}
	})

	step("07 a ten-year-old on the same computer stays local", func(t *testing.T) {
		n := j.count()
		if loc := j.allow("0", true, true, ""); !strings.Contains(loc, "err=passInvalid") || r.s.Config().Accounts[0].StudyEnabled {
			t.Errorf("online hints for a ten-year-old: %s", loc)
		}
		if loc := j.allow("0", true, false, ""); !strings.Contains(loc, "ok=saved") {
			t.Fatalf("study help on this computer: %s", loc)
		}
		if s := j.study(tokA); s == nil || s.Online || s.Band != "9-12" {
			t.Fatalf("Ana: %+v", s)
		}
		if a := j.turn(tokA, studyTurn{}); !a.local() {
			t.Errorf("a local step: %+v", a)
		}
		if a := j.turn(tokA, studyTurn{Text: askEn}); a.code != 403 {
			t.Errorf("a ten-year-old's own words: %d", a.code)
		}
		// The profile decides the age, never what a page or a child types.
		typed := fmt.Sprintf(`{"subject":"science","flag":"","lang":"en","text":%q,"band":"16-17","version":%d}`, askEn, r.s.Config().SettingsVersion)
		if w := r.do(req{method: "POST", path: "/v1/study", token: tokA, body: typed}); w.Code != 400 {
			t.Errorf("a typed age: %d", w.Code)
		}
		html := j.page("0")
		shows(t, html, "ready_young", "Ana")
		if strings.Contains(html, T("en", "ready_ask")) || strings.Contains(html, `name="online"`) {
			t.Error("the ten-year-old's page offers online hints")
		}
		if loc := j.press("/parent/tutor-check", "0", url.Values{}); !strings.Contains(loc, "err=bad_input") {
			t.Errorf("readiness for a ten-year-old: %s", loc)
		}
		if j.count() != n {
			t.Errorf("something left the computer: %s", j.since(n))
		}
	})

	step("08 a lower age group ends the permission for good", func(t *testing.T) {
		n := j.count()
		j.band("1", "9-12")
		if s := j.study(tokB); s == nil || s.Online {
			t.Errorf("Luka with the age group 9 to 12: %+v", s)
		}
		if a := ask(); a.code != 403 {
			t.Errorf("a question after the change: %d", a.code)
		}
		j.band("1", "13-15")
		if s := j.study(tokB); s == nil || s.Online {
			t.Errorf("the old permission came back with the old age group: %+v", s)
		}
		if a := ask(); a.code != 403 || j.count() != n {
			t.Errorf("a question without a new permission: %d, sent %s", a.code, j.since(n))
		}
		j.allow("1", true, true, "")
	})

	step("09 a change in the middle of a question counts at once", func(t *testing.T) {
		change := func(path string, f func()) {
			j.at(func(_ http.ResponseWriter, q *http.Request) bool {
				if strings.HasSuffix(q.URL.Path, path) {
					j.at(nil)
					f()
				}
				return false
			})
		}
		for _, c := range []struct {
			name, path, sent string
			f                func()
		}{
			{"online hints unticked during the permission check", "permission", "permission", func() { j.allow("1", true, false, "") }},
			{"a lower age group during the permission check", "permission", "permission", func() { j.band("1", "9-12") }},
			{"online hints unticked during the lesson", "lesson", "permission lesson", func() { j.allow("1", true, false, "") }},
		} {
			j.wait(24 * time.Hour)
			n := j.count()
			change(c.path, c.f)
			if a := ask(); a.code != 403 || a.Question != "" || j.since(n) != c.sent {
				t.Errorf("%s: %d %q, sent %s", c.name, a.code, a.Question, j.since(n))
			}
			j.band("1", "13-15")
			j.allow("1", true, true, "")
		}
		if a := ask(); !a.online() {
			t.Errorf("after the parent allowed it again: %+v", a)
		}
	})

	// Trouble on the way: the child gets a local hint, no lesson leaves for a service that is not ready, and Guard
	// then rests for two minutes instead of sending the next question into the same trouble.
	answer := func(status int, header, value, body string) gateway {
		return func(w http.ResponseWriter, _ *http.Request) bool {
			if header != "" {
				w.Header().Set(header, value)
			}
			w.WriteHeader(status)
			fmt.Fprint(w, body)
			return true
		}
	}
	drop := func(w http.ResponseWriter, _ *http.Request) bool {
		if c, _, err := w.(http.Hijacker).Hijack(); err == nil {
			c.Close()
		}
		return true
	}
	silent := func(_ http.ResponseWriter, q *http.Request) bool { <-q.Context().Done(); return true }
	only := func(path string, g gateway) gateway {
		return func(w http.ResponseWriter, q *http.Request) bool {
			return strings.HasSuffix(q.URL.Path, path) && g(w, q)
		}
	}
	fmt.Fprintln(&j.report, "| Trouble | Left the computer | The child waited | Next question, one minute later |\n|---|---|---|---|")
	trouble := func(name, sentNow, says string, most time.Duration, start func(), stop func()) {
		step("10 "+name, func(t *testing.T) {
			j.wait(24 * time.Hour)
			n := j.count()
			start()
			a := ask()
			if !a.local() || j.since(n) != sentNow {
				t.Errorf("%+v, sent %s", a, j.since(n))
			}
			if a.took > most {
				t.Errorf("the child waited %.1f s", a.took.Seconds())
			}
			waited, first := a.took, j.since(n)
			if says != "" {
				html := ready()
				if says == "ready_check_wait" || says == "ready_check_odd" || says == "ready_check_busy" || says == "ready_check_off" {
					shows(t, html, says, r.now.Format("15:04"))
				}
				if strings.Contains(html, tf("en", "ready_yes", "Luka")) {
					t.Error("the parent page says it is ready")
				}
			}
			j.wait(time.Minute)
			n = j.count()
			if a = ask(); !a.local() || j.since(n) != "" || a.took > time.Second {
				t.Errorf("one minute later: %+v in %.1f s, sent %s", a, a.took.Seconds(), j.since(n))
			}
			next := j.since(n)
			if next == "" {
				next = "nothing sent, local hint at once"
			}
			fmt.Fprintf(&j.report, "| %s | %s | %.1f s | %s |\n", name, first, waited.Seconds(), next)
			stop()
			j.at(nil)
			j.wait(2 * time.Minute)
			if a = ask(); !a.online() {
				t.Errorf("after the trouble: %+v", a)
			}
		})
	}
	nothing := func() {}
	gate := func(g gateway) func() { return func() { j.at(g) } }
	lever := func(name, mode string) func() { return func() { j.pull(name, map[string]any{"mode": mode}) } }
	trouble("the hint service is down", "permission", "ready_check_busy", time.Second, lever("model", "down"), lever("model", "ok"))
	trouble("the connection drops at the permission check", "permission", "ready_check_off", time.Second, gate(drop), nothing)
	trouble("a gateway without these routes (404)", "permission", "ready_check_odd", time.Second, gate(answer(404, "", "", "not found")), nothing)
	trouble("a gateway that sends elsewhere (302)", "permission", "ready_check_odd", time.Second, gate(answer(302, "Location", "https://elsewhere.invalid/", "")), nothing)
	trouble("a sign-in page in place of an answer (200)", "permission", "ready_check_odd", time.Second, gate(answer(200, "Content-Type", "text/html", "<html>Sign in</html>")), nothing)
	trouble("a gateway that wants something else (400)", "permission", "ready_check_odd", time.Second, gate(answer(400, "", "", "")), nothing)
	trouble("a gateway with a failing service behind it (502)", "permission", "ready_check_busy", time.Second, gate(answer(502, "Content-Type", "text/html", "<html>Bad gateway</html>")), nothing)
	trouble("the connection drops during the lesson", "permission lesson", "", time.Second, gate(only("lesson", drop)), nothing)
	trouble("a page in place of the hint", "permission lesson", "", time.Second, gate(only("lesson", answer(200, "Content-Type", "text/html", "<html>Sign in</html>"))), nothing)
	trouble("the permission check never ends", "permission", "", 7*time.Second, gate(silent), nothing)
	trouble("the AI never answers", "permission lesson", "", 13*time.Second, lever("model", "hang"), lever("model", "ok"))
	// The desktop's web server ends every answer after 15 seconds. The local hint must be there before that.
	trouble("a slow permission check, then no answer at all", "permission lesson", "", 14500*time.Millisecond, gate(func(w http.ResponseWriter, q *http.Request) bool {
		if strings.HasSuffix(q.URL.Path, "lesson") {
			return silent(w, q)
		}
		time.Sleep(5 * time.Second)
		return false
	}), nothing)

	step("11 a confirmed check or a good answer ends the rest", func(t *testing.T) {
		j.wait(24 * time.Hour)
		j.pull("model", map[string]any{"mode": "down"})
		ask()
		j.pull("model", map[string]any{"mode": "ok"})
		shows(t, ready(), "ready_check_yes", r.now.Format("15:04"))
		if a := ask(); !a.online() {
			t.Errorf("right after the parent's confirmed check: %+v", a)
		}
	})

	step("12 too many requests from one address", func(t *testing.T) {
		j.wait(24 * time.Hour)
		j.mu.Lock()
		j.ip = "203.0.113.9"
		j.mu.Unlock()
		defer func() { j.mu.Lock(); j.ip = "198.51.100.2"; j.mu.Unlock() }()
		for try := 0; ; try++ { // the service counts real minutes: start again if one ended in the middle
			crowd := j.pull("crowd", map[string]any{"ip": "203.0.113.9"})
			n := j.count()
			a, html := ask(), ready()
			if j.pull("minute", nil).Minute != crowd.Minute && try < 3 {
				j.wait(3 * time.Minute)
				continue
			}
			if crowd.Status != 429 || !a.local() || j.since(n) != "permission permission" {
				t.Errorf("the service said %d; %+v, sent %s", crowd.Status, a, j.since(n))
			}
			shows(t, html, "ready_check_wait", r.now.Format("15:04"))
			return
		}
	})

	step("13 two teens ask for the last shared question at once", func(t *testing.T) {
		j.wait(24 * time.Hour)
		if loc := j.allow("2", true, true, ""); !strings.Contains(loc, "ok=saved") {
			t.Fatalf("Nino: %s", loc)
		}
		j.pull("spend", map[string]any{"who": "first", "n": 9})
		// Both lessons wait at the gateway until both have permission.
		both := make(chan struct{}, 2)
		j.at(only("lesson", func(http.ResponseWriter, *http.Request) bool {
			both <- struct{}{}
			for end := time.Now().Add(4 * time.Second); len(both) < 2 && time.Now().Before(end); {
				time.Sleep(time.Millisecond)
			}
			return false
		}))
		n := j.count()
		var got [2]told
		var wg sync.WaitGroup
		for i, token := range []string{tokB, tokC} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				got[i] = j.turn(token, studyTurn{Text: askEn})
			}()
		}
		wg.Wait()
		j.at(nil)
		if got[0].online() == got[1].online() || got[0].local() == got[1].local() || len(both) != 2 {
			t.Errorf("one online hint and one local hint expected: %+v and %+v, sent %s", got[0], got[1], j.since(n))
		}
		if w := j.pull("seen", nil); w.Used != 10 {
			t.Errorf("%d of 10 shared questions used", w.Used)
		}
		j.account(t, "Online questions used today: 10 of 10.", "Until then Guard gives hints on each computer.")
		n = j.count()
		if a := ask(); !a.local() || j.since(n) != "permission" {
			t.Errorf("after the last shared question: %+v, sent %s", a, j.since(n))
		}
		shows(t, ready(), "ready_check_no", r.now.Format("15:04"))
		if s := j.study(tokB); s == nil || !s.Online || s.Left == 0 {
			t.Errorf("the child's own practice ended with the family's shared questions: %+v", s)
		}
		// Midnight in London starts a new shared day.
		j.wait(24 * time.Hour)
		if a := ask(); !a.online() {
			t.Errorf("the next day: %+v", a)
		}
	})

	step("14 disconnecting ends the old pass for good", func(t *testing.T) {
		j.wait(24 * time.Hour)
		if w := j.pull("revoke", map[string]any{"who": "first"}); w.Status != 303 {
			t.Fatalf("disconnect: %d", w.Status)
		}
		j.account(t, "Connected computers: 0. Places used: 2 of 5.")
		n := j.count()
		if a := ask(); !a.local() || j.since(n) != "permission" {
			t.Errorf("after disconnecting: %+v, sent %s", a, j.since(n))
		}
		html := ready()
		shows(t, html, "ready_check_no", r.now.Format("15:04"))
		w := j.pull("pass", map[string]any{"who": "first", "code": code})
		passes = append(passes, w.Pass)
		if w.Pass == "" || w.Pass == passes[0] {
			t.Fatal("no new pass after disconnecting")
		}
		j.allow("1", true, true, w.Pass)
		html = j.page("1")
		shows(t, html, "ready_check_new") // the refusal was about the old pass
		if a := ask(); !a.online() {
			t.Errorf("with the new pass: %+v", a)
		}
		j.allow("1", true, true, passes[0])
		n = j.count()
		if a := ask(); !a.local() || j.since(n) != "permission" {
			t.Errorf("the old pass came back to life: %+v, sent %s", a, j.since(n))
		}
		j.allow("1", true, true, passes[1])
	})

	step("15 the trial ends by itself", func(t *testing.T) {
		j.wait(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC).Sub(r.now)) // 31 days after the start
		n := j.count()
		if s := j.study(tokB); s == nil || s.Online || s.Limit != 3 {
			t.Errorf("after the trial: %+v", s)
		}
		if a := ask(); a.code != 403 {
			t.Errorf("a question after the trial: %d", a.code)
		}
		for i := 0; i < 3; i++ {
			if a := j.turn(tokB, studyTurn{}); !a.local() {
				t.Errorf("local step %d: %+v", i+1, a)
			}
		}
		if a := j.turn(tokB, studyTurn{}); a.Flag != "limit" {
			t.Errorf("the fourth local step: %+v", a)
		}
		shows(t, j.page("1"), "ready_pass_bad")
		if j.count() != n {
			t.Errorf("something left the computer: %s", j.since(n))
		}
		if w := j.pull("trial", map[string]any{"who": "first", "code": code}); w.Status != 409 {
			t.Errorf("a second trial: %d", w.Status)
		}
		if w := j.pull("pass", map[string]any{"who": "first", "code": code}); w.Status != 400 {
			t.Errorf("a pass without a trial or a plan: %d", w.Status)
		}
	})

	step("16 the family plan, from payment to refund", func(t *testing.T) {
		who := map[string]any{"who": "first", "code": code}
		if w := j.pull("checkout", who); w.Status != 303 || !strings.HasPrefix(w.Location, "https://checkout.stripe.com/") {
			t.Fatalf("checkout: %d %s", w.Status, w.Location)
		}
		if w := j.pull("pass", who); w.Status != 400 {
			t.Errorf("opening the payment page already gave a pass: %d", w.Status)
		}
		j.pull("subscribe", who)
		w := j.pull("pass", who)
		if w.Pass == "" || strings.HasPrefix(w.Pass, "T.") {
			t.Fatalf("a paid pass: %d", w.Status)
		}
		passes = append(passes, w.Pass)
		j.allow("1", true, true, w.Pass)
		if s := j.study(tokB); s == nil || !s.Online || s.Limit != 30 {
			t.Errorf("with the plan: %+v", s)
		}
		if a := ask(); !a.online() {
			t.Errorf("with the plan: %+v", a)
		}
		j.account(t, "Online questions used today: 1 of 30.", "Connected computers: 1. Places used: 1 of 5.")
		for _, c := range []struct {
			name, lever string
			bad, good   map[string]any
		}{
			{"a failed payment", "sub", map[string]any{"status": "past_due"}, map[string]any{"status": "active"}},
			{"a refund", "charge", map[string]any{"refunded": true}, map[string]any{"refunded": false}},
			{"a disputed payment", "charge", map[string]any{"disputed": true}, map[string]any{"disputed": false}},
			{"a cancelled plan", "sub", map[string]any{"status": "canceled"}, map[string]any{"status": "active"}},
		} {
			j.pull(c.lever, map[string]any{"who": "first", "patch": c.bad})
			n := j.count()
			if a := ask(); !a.local() || j.since(n) != "permission" {
				t.Errorf("%s: %+v, sent %s", c.name, a, j.since(n))
			}
			j.pull(c.lever, map[string]any{"who": "first", "patch": c.good})
			if a := ask(); !a.online() {
				t.Errorf("after %s was settled: %+v", c.name, a)
			}
		}
		// The payment company is away: no lesson leaves, and disconnecting still works.
		j.pull("billing", map[string]any{"mode": "down"})
		n := j.count()
		if a := ask(); !a.local() || j.since(n) != "permission" {
			t.Errorf("no answer about the payment: %+v, sent %s", a, j.since(n))
		}
		if w := j.pull("page", who); w.Status != 200 || !strings.Contains(w.Text, "Manage or cancel") || !strings.Contains(w.Text, "Disconnect online help") {
			t.Errorf("the account page during the outage: %d", w.Status)
		}
		j.pull("billing", map[string]any{"mode": "ok"})
		j.wait(3 * time.Minute)
		if a := ask(); !a.online() {
			t.Errorf("after the outage: %+v", a)
		}
	})

	step("17 renewal, and a disconnection in the middle of one", func(t *testing.T) {
		who := map[string]any{"who": "first", "code": code}
		places := j.pull("seen", nil).Places
		j.pull("renew", who)
		if a := ask(); !a.online() {
			t.Errorf("the pass in use until its own last day: %+v", a)
		}
		j.wait(31 * 24 * time.Hour)
		n := j.count()
		if a := ask(); a.code != 403 || j.count() != n {
			t.Errorf("the pass of the last period: %d, sent %s", a.code, j.since(n))
		}
		w := j.pull("pass", who)
		passes = append(passes, w.Pass)
		j.allow("1", true, true, w.Pass)
		if a := ask(); !a.online() {
			t.Errorf("the renewed pass: %+v", a)
		}
		if now := j.pull("seen", nil).Places; places != 1 || now != 1 {
			t.Errorf("renewing the same computer took another place: %d, then %d", places, now)
		}
		if w := j.pull("renewDuringDisconnect", who); w.Status != 400 || w.Pass != "" || w.Location == "" {
			t.Errorf("the renewal won over the disconnection: %d", w.Status)
		}
		n = j.count()
		if a := ask(); !a.local() || j.since(n) != "permission" {
			t.Errorf("after disconnecting during a renewal: %+v, sent %s", a, j.since(n))
		}
	})

	step("18 unticking online hints is enough to stop", func(t *testing.T) {
		w := j.pull("pass", map[string]any{"who": "first", "code": code})
		passes = append(passes, w.Pass)
		j.allow("1", true, true, w.Pass)
		if a := ask(); !a.online() {
			t.Fatalf("before: %+v", a)
		}
		n := j.count()
		j.allow("1", true, false, "")
		if a := ask(); a.code != 403 || j.count() != n {
			t.Errorf("after: %d, sent %s", a.code, j.since(n))
		}
		if a := j.turn(tokB, studyTurn{}); !a.local() {
			t.Errorf("practice on this computer: %+v", a)
		}
	})

	step("19 what left the computer and what was kept", func(t *testing.T) {
		tables := j.pull("seen", nil).Tables
		for _, secret := range append([]string{code, "marmalade", "example.invalid", "Luka", kidB, tokB}, passes...) {
			if strings.Contains(tables, secret) {
				t.Errorf("the service kept %.12s…", secret)
			}
		}
		fields := map[string]string{"/guard-ai/permission": "code pass", "/guard-ai/lesson": "band code lang pass previous subject text"}
		type total struct{ n, least, most int }
		sizes := map[string]*total{}
		for _, s := range j.out {
			var names []string
			for k, v := range s.body {
				names = append(names, k)
				for _, secret := range []string{"Luka", "Nino", "Ana", kidB, kidC, tokB, tokC, "2468"} {
					if strings.Contains(v, secret) {
						t.Errorf("%s: %s holds %.8s…", s.path, k, secret)
					}
				}
			}
			slices.Sort(names)
			if got := strings.Join(names, " "); got != fields[s.path] {
				t.Errorf("%s: %s", s.path, got)
			}
			if got := strings.Join(s.headers, " "); got != "Accept-Encoding Content-Length Content-Type User-Agent" {
				t.Errorf("%s: headers %s", s.path, got)
			}
			if sizes[s.path] == nil {
				sizes[s.path] = &total{least: s.bytes, most: s.bytes}
			}
			z := sizes[s.path]
			z.n, z.least, z.most = z.n+1, min(z.least, s.bytes), max(z.most, s.bytes)
		}
		fmt.Fprintln(&j.report, "\n| Request | Times | Fields | Headers | Bytes |\n|---|---|---|---|---|")
		for _, path := range []string{"/guard-ai/permission", "/guard-ai/lesson"} {
			if z := sizes[path]; z != nil {
				fmt.Fprintf(&j.report, "| %s | %d | %s | Accept-Encoding, Content-Length, Content-Type, User-Agent | %d to %d |\n", path, z.n, strings.ReplaceAll(fields[path], " ", ", "), z.least, z.most)
			}
		}
	})
	if file := os.Getenv("KG_JOURNEY_REPORT"); file != "" {
		if err := os.WriteFile(file, []byte(j.report.String()), 0o600); err != nil {
			t.Error(err)
		}
	}
}
