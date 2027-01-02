package api

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/news"
	"raisesteady-guard/agent/internal/store"
)

//go:embed web/*
var webFS embed.FS

var pageTmpl = template.Must(template.New("parent.html").Funcs(template.FuncMap{
	"t":  T,
	"tf": func(lang, key string, a ...any) string { return fmt.Sprintf(T(lang, key), a...) },
}).ParseFS(webFS, "web/parent.html"))

var appCSS = func() []byte {
	tok, _ := webFS.ReadFile("web/tokens.css")
	css, _ := webFS.ReadFile("web/parent.css")
	return append(append(tok, '\n'), css...)
}()

const (
	sessionCookie = "kg_parent"
	// sessionTTL is absolute: the parent signs in again after 10 minutes.
	sessionTTL = 10 * time.Minute
	// setupTTL: a first-run form stays valid while the parent reads the terms.
	setupTTL    = 2 * time.Hour
	maxSessions = 16
	maxForm     = 64 << 10
)

type session struct {
	account string
	pinSalt string
	csrf    string
	exp     time.Time
	window  grantWindow
	// setup marks the session of the first-run form (P2-194). It carries the
	// form's CSRF token and nothing else: it never counts as signed in.
	setup bool
}

func (s *Server) parentRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/parent", s.handleParent)
	mux.HandleFunc("/parent/app.css", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(appCSS)
	})
	// Keep the parent interface offline. Never mount the template filesystem.
	for _, name := range []string{"geist-latin.woff2", "geist-cyrillic.woff2", "noto-sans-georgian.woff2", "orbitron-variable.woff2", "OFL.txt"} {
		mux.HandleFunc("GET /parent/fonts/"+name, func(w http.ResponseWriter, r *http.Request) {
			data, err := webFS.ReadFile("web/fonts/" + name)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			mime := "font/woff2"
			if name == "OFL.txt" {
				mime = "text/plain; charset=utf-8"
			}
			w.Header().Set("Content-Type", mime)
			w.Header().Set("Cache-Control", "private, no-cache")
			_, _ = w.Write(data)
		})
	}
	mux.HandleFunc("/parent/state", s.handleSetupState)
	mux.HandleFunc("/parent/recheck", s.post(true, s.handleRecheck))
	mux.HandleFunc("/parent/setup", s.post(false, s.handleSetup))
	mux.HandleFunc("/parent/login", s.post(false, s.handleLogin))
	mux.HandleFunc("/parent/logout", s.post(true, s.handleLogout))
	mux.HandleFunc("/parent/save", s.post(true, s.handleSave))
	mux.HandleFunc("/parent/defaults", s.post(true, s.handleDefaults))
	mux.HandleFunc("/parent/accounts", s.post(true, s.handleAccounts))
	mux.HandleFunc("/parent/pin", s.post(true, s.handleChangePin))
	mux.HandleFunc("/parent/pause", s.post(true, s.handlePause))
	mux.HandleFunc("/parent/tutor", s.post(true, s.handleTutorSettings))
	mux.HandleFunc("/parent/tutor-check", s.post(true, s.handleReadyCheck))
	mux.HandleFunc("/parent/access", s.post(true, s.handleAccess))
	mux.HandleFunc("/parent/lesson", s.post(true, s.launchLesson))
	s.offlineRoutes(mux)
	mux.HandleFunc("/study/policy", s.lessonAction)
	mux.HandleFunc("/study/reserve", s.lessonAction)
	mux.HandleFunc("/study/cancel", s.lessonAction)
	mux.HandleFunc("/study/turn", s.lessonAction)
	mux.HandleFunc("/study/end", s.lessonAction)
	mux.HandleFunc("/parent/news", s.post(true, s.handleNews))
	mux.HandleFunc("/parent/request", s.post(true, s.handleRequestAnswer))
	mux.HandleFunc("/parent/apps", s.post(true, s.handleApps))
	mux.HandleFunc("/parent/policy", s.post(true, s.handlePolicy))
	mux.HandleFunc("/parent/words", s.post(true, s.handleWords))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.Redirect(w, r, "/parent", http.StatusSeeOther)
			return
		}
		if r.URL.Path == "/favicon.ico" {
			// No icon: an empty answer, so the browser logs no error on the parent page.
			w.WriteHeader(http.StatusNoContent)
			return
		}
		http.NotFound(w, r)
	})
}

func (s *Server) htmlHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	h.Set("X-Frame-Options", "DENY")
}

func (s *Server) selfOrigin(o string) bool {
	p := strconv.Itoa(s.Port)
	return o == "http://127.0.0.1:"+p || o == "http://localhost:"+p
}

// session returns the signed-in parent's session. A first-run form's
// session is never one.
func (s *Server) session(r *http.Request) (string, *session) {
	if tok, ss := s.anySession(r); ss != nil && !ss.setup {
		return tok, ss
	}
	return "", nil
}

// setupSession returns the session of the first-run form.
func (s *Server) setupSession(r *http.Request) (string, *session) {
	if tok, ss := s.anySession(r); ss != nil && ss.setup {
		return tok, ss
	}
	return "", nil
}

func (s *Server) anySession(r *http.Request) (string, *session) {
	c, err := r.Cookie(sessionCookie)
	if err != nil || !core.ValidToken(c.Value) {
		return "", nil
	}
	// Resolve outside the session lock. A session may be presented from
	// multiple connections. Refuse an unknown or different owner without
	// logging out the legitimate parent on another account.
	account := s.parentAccount(r)
	if account == "" {
		return "", nil
	}
	salt := s.Config().Pin.Salt
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	now := s.now()
	for k, v := range s.sessions {
		if !v.window.valid(now, v.exp) {
			delete(s.sessions, k)
		}
	}
	for k, v := range s.sessions {
		if core.ConstantTimeEqual(k, c.Value) && v.account == account {
			if !v.setup && v.pinSalt != salt {
				delete(s.sessions, k)
				return "", nil
			}
			return k, v
		}
	}
	return "", nil
}

func (s *Server) parentAccount(r *http.Request) string {
	if s.ParentAccount == nil {
		return ""
	}
	return s.ParentAccount(r.RemoteAddr, s.Port)
}

func (s *Server) addSession(setup bool, account, salt string) (string, *session) {
	if account == "" {
		return "", nil
	}
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	if s.sessions == nil {
		s.sessions = map[string]*session{}
	}
	if len(s.sessions) >= maxSessions {
		var oldest string
		for k, v := range s.sessions {
			if oldest == "" || v.exp.Before(s.sessions[oldest].exp) {
				oldest = k
			}
		}
		delete(s.sessions, oldest)
	}
	tok := core.NewToken()
	ttl := sessionTTL
	if setup {
		ttl = setupTTL
	}
	now := s.now()
	ss := &session{account: account, pinSalt: salt, csrf: core.NewToken(), exp: now.Add(ttl), setup: setup, window: newGrantWindow(now, ttl)}
	s.sessions[tok] = ss
	return tok, ss
}

// First-run setup on the parent page (P2-194) --------------------------------
//
// A package install starts the protection at once and leaves the config
// "pending": no PIN, no age. Until the parent finishes the form, /parent
// shows only that form. Anyone at this computer can open it (there is no PIN
// yet); a web page cannot post it (same-origin checks and the form's token).

var errSetupDone = errors.New("the setup is already finished")

// handleSetupState answers the launcher: is this RaiseSteady Guard, and does
// the first-run setup still wait? It says nothing else.
func (s *Server) handleSetupState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"app": core.AppName, "setup": s.Config().SetupPending})
}

// AskSetupState asks the service on this computer whether the first-run
// setup still waits. An error means the service does not answer.
func AskSetupState(port int) (bool, error) {
	c := &http.Client{Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := c.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/parent/state")
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	var out struct {
		App   string `json:"app"`
		Setup bool   `json:"setup"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4<<10)).Decode(&out) != nil || out.App != core.AppName {
		return false, errors.New("another program answers on the port")
	}
	return out.Setup, nil
}

// setupRedirect goes back to the form with a message (shown under the
// button, so the address ends at the message) and keeps what was chosen.
func (s *Server) setupRedirect(w http.ResponseWriter, r *http.Request, lang, msg string) {
	q := url.Values{}
	q.Set("lang", lang)
	f := r.PostForm
	if f.Get("_unsaved") == "1" {
		msg = "not_saved"
	}
	q.Set("err", msg)
	if b := f.Get("band"); b != "" {
		q.Set("band", b)
	}
	if f.Get("agree") == "yes" {
		q.Set("agree", "1")
	}
	if f.Get("dns") != "on" {
		q.Set("dns", "off")
	}
	if f.Get("news") != "on" {
		q.Set("news", "off")
	} else {
		q.Set("news", "on")
	}
	http.Redirect(w, r, "/parent?"+q.Encode()+"#msg", http.StatusSeeOther)
}

func (s *Server) canSetup(w http.ResponseWriter, r *http.Request, lang string, cfg core.Config) bool {
	if s.SetupAllowed != nil && s.SetupAllowed(r.RemoteAddr, cfg.Port, cfg.SetupOwner) {
		return true
	}
	s.htmlHeaders(w)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	http.Error(w, T(lang, "setup_owner"), http.StatusForbidden)
	return false
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	if !cfg.SetupPending {
		s.redirect(w, r, lang, "", "")
		return
	}
	f := r.PostForm
	if !s.canSetup(w, r, lang, cfg) {
		return
	}
	_, sess := s.setupSession(r)
	if sess == nil || !core.ConstantTimeEqual(f.Get("csrf"), sess.csrf) {
		s.setupRedirect(w, r, lang, "stale")
		return
	}
	if f.Get("agree") != "yes" {
		s.setupRedirect(w, r, lang, "setup_agree")
		return
	}
	var band *core.Band
	for i := range s.Bands.List {
		if s.Bands.List[i].ID == f.Get("band") {
			band = &s.Bands.List[i]
		}
	}
	if band == nil {
		s.setupRedirect(w, r, lang, "setup_age")
		return
	}
	p1, p2 := f.Get("pinNew"), f.Get("pinAgain")
	if p1 != p2 || !core.ValidPin(p1) {
		s.setupRedirect(w, r, lang, "setup_pin")
		return
	}
	h, err := core.HashPin(p1)
	if err != nil {
		s.setupRedirect(w, r, lang, "setup_pin")
		return
	}
	st := core.SettingsForBand(*band)
	st.FamilyDNSOff = f.Get("dns") != "on"
	newsChoice := core.NewsOff
	if f.Get("news") == "on" {
		newsChoice = core.NewsOn
	}
	err = s.updateForm(r, func(c *core.Config) error {
		if !c.SetupPending {
			return errSetupDone
		}
		c.Pin, c.SetupPending, c.SetupOwner = h, false, ""
		c.News = newsChoice
		for i := range c.Accounts {
			c.Accounts[i].Settings = st
		}
		return nil
	})
	if errors.Is(err, errSetupDone) {
		s.redirect(w, r, lang, "", "")
		return
	}
	if err != nil {
		s.setupRedirect(w, r, lang, "bad_input")
		return
	}
	// The form's sessions end here; the parent who finished is signed in.
	s.sessMu.Lock()
	for k, v := range s.sessions {
		if v.setup {
			delete(s.sessions, k)
		}
	}
	s.sessMu.Unlock()
	tok, _ := s.addSession(false, sess.account, h.Salt)
	setCookie(w, sessionCookie, tok, 0)
	s.redirect(w, r, lang, "ok", "setup_done", "sec", "setup")
}

type termBlock struct {
	Head bool
	Text string
}

// termBlocks turns the terms text (lines; "# " starts a heading) into blocks.
func termBlocks(text string) []termBlock {
	var out []termBlock
	for _, l := range strings.Split(text, "\n") {
		l = strings.TrimSpace(l)
		switch {
		case l == "":
		case strings.HasPrefix(l, "# "):
			out = append(out, termBlock{Head: true, Text: strings.TrimPrefix(l, "# ")})
		default:
			out = append(out, termBlock{Text: l})
		}
	}
	return out
}

// setupPage shows the first-run form and nothing else.
func (s *Server) setupPage(w http.ResponseWriter, r *http.Request, d pageData, lang string) {
	q := r.URL.Query()
	d.Setup, d.Title = true, T(lang, "setup_title")
	d.MsgKind, d.Msg = "", ""
	switch k := q.Get("err"); k {
	case "policyFailed", "changed", "stale", "bad_input", "not_saved", "setup_age", "setup_pin":
		d.MsgKind, d.Msg = "err", T(lang, k)
	case "setup_agree":
		d.MsgKind, d.Msg = "err", T(lang, "setup_agree_err")
	}
	tok, sess := s.setupSession(r)
	if sess == nil {
		tok, sess = s.addSession(true, s.parentAccount(r), "")
		if sess == nil {
			http.Error(w, T(lang, "no_account"), http.StatusForbidden)
			return
		}
		setCookie(w, sessionCookie, tok, 0)
	}
	d.CSRF = sess.csrf
	d.Terms = termBlocks(core.Terms(lang))
	for _, b := range s.Bands.List {
		d.Bands = append(d.Bands, bandOpt{ID: b.ID, Label: fmt.Sprintf(T(lang, "years"), strings.ReplaceAll(b.ID, "-", "–")), Selected: b.ID == q.Get("band")})
	}
	d.SetupAgree = q.Get("agree") == "1"
	d.SetupDNS = q.Get("dns") != "off"
	d.SetupNews = q.Get("news") == "on"
	d.WholeComputer = s.WholeComputer
	if s.LocalAccounts != nil {
		var names []string
		for _, la := range s.LocalAccounts() {
			if la.Admin {
				names = append(names, la.Name)
			}
		}
		d.SetupAdmins = strings.Join(names, ", ")
	}
	s.htmlHeaders(w)
	w.Header().Set("Cache-Control", "no-store")
	_ = pageTmpl.Execute(w, d)
}

type postFunc func(w http.ResponseWriter, r *http.Request, lang string, sess *session, sessTok string)

// post wraps a parent-page form: POST only, same-origin only, form size cap,
// and (when needAuth) a valid session plus its CSRF token.
func (s *Server) post(needAuth bool, fn postFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if o := r.Header.Get("Origin"); o != "" && !s.selfOrigin(o) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if sf := r.Header.Get("Sec-Fetch-Site"); sf != "" && sf != "same-origin" && sf != "none" {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxForm)
		if err := r.ParseForm(); err != nil {
			http.Error(w, "bad form", http.StatusBadRequest)
			return
		}
		r.PostForm.Del("_unsaved")
		lang := r.PostForm.Get("lang")
		if !validLang(lang) {
			lang = pickLang(r)
		}
		var tok string
		var sess *session
		if needAuth {
			tok, sess = s.session(r)
			if sess == nil {
				// Signing out twice is no news. Everything else was meant to change something and did not.
				if r.URL.Path == "/parent/logout" {
					s.redirect(w, r, lang, "", "")
				} else {
					s.redirect(w, r, lang, "err", "signed_out")
				}
				return
			}
			if !core.ConstantTimeEqual(r.PostForm.Get("csrf"), sess.csrf) {
				s.redirect(w, r, lang, "err", "stale")
				return
			}
		}
		r.PostForm.Del("_changed")
		if needAuth {
			c := s.Config()
			if !validForm(r, c) {
				s.redirect(w, r, lang, "err", "changed", "a", strconv.Itoa(formAccount(r, c)), "sec", sectionOf(r))
				return
			}
		}
		fn(w, r, lang, sess, tok)
	}
}

func (s *Server) redirect(w http.ResponseWriter, r *http.Request, lang, kind, msg string, extra ...string) {
	if r.PostForm.Get("_changed") == "1" {
		kind, msg = "err", "changed"
		extra = append(extra, "sec", sectionOf(r))
	}
	if r.PostForm.Get("_unsaved") == "1" {
		kind, msg = "err", "not_saved"
	}
	q := url.Values{}
	q.Set("lang", lang)
	if kind != "" {
		q.Set(kind, msg)
	}
	for i := 0; i+1 < len(extra); i += 2 {
		q.Set(extra[i], extra[i+1])
	}
	// Land on the section that was saved, where its answer shows (P2-271); the page has no scripts.
	frag := ""
	if id := secAnchor[q.Get("sec")]; id != "" {
		frag = "#" + id
	}
	http.Redirect(w, r, "/parent?"+q.Encode()+frag, http.StatusSeeOther)
}

// Where each saved section lands in web/parent.html: its heading ("<sec>-h"), except the limits,
// which land on their Apply now button, so its answer right below is in view (P2-271).
var secAnchor = map[string]string{"now": "now-h", "browsers": "browsers-h", "tutor": "tutor-h", "accounts": "accounts-h", "apps": "apps-h", "limits": "limits-apply", "news": "news-h", "pause": "pause-h", "pin": "pin-h", "requests": "requests-h", "ready": "ready", "words": "words-h"}

func setCookie(w http.ResponseWriter, name, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/parent", MaxAge: maxAge, HttpOnly: true, SameSite: http.SameSiteStrictMode})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	if cfg.SetupPending {
		// No PIN exists yet: the page shows the first-run form.
		s.redirect(w, r, lang, "", "")
		return
	}
	ok, left, retry, err := s.Lock.VerifyKey("parent", cfg.Pin, r.PostForm.Get("pin"))
	switch {
	case ok:
		tok, session := s.addSession(false, s.parentAccount(r), cfg.Pin.Salt)
		if session == nil {
			http.Error(w, T(lang, "no_account"), http.StatusForbidden)
			return
		}
		// Some browsers restore session cookies. The server still checks
		// the account, PIN generation and absolute deadline on each use.
		setCookie(w, sessionCookie, tok, 0)
		s.redirect(w, r, lang, "", "")
	case errors.Is(err, core.ErrLocked):
		s.redirect(w, r, lang, "err", "locked", "wait", strconv.Itoa(int(retry.Minutes()+0.999)))
	default:
		s.redirect(w, r, lang, "err", "wrong_pin", "left", strconv.Itoa(left))
	}
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request, lang string, _ *session, tok string) {
	s.sessMu.Lock()
	delete(s.sessions, tok)
	s.sessMu.Unlock()
	setCookie(w, sessionCookie, "", -1)
	s.redirect(w, r, lang, "", "")
}

func formAccount(r *http.Request, cfg core.Config) int {
	if r.PostForm.Has("accountID") {
		return indexOfSID(&cfg, r.PostForm.Get("accountID"))
	}
	i, err := strconv.Atoi(r.PostForm.Get("a"))
	if err != nil || i < 0 || i >= len(cfg.Accounts) {
		return -1
	}
	return i
}

func atoiRange(s string, lo, hi int) (int, bool) {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	return n, err == nil && n >= lo && n <= hi
}

func (s *Server) handleSave(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	f := r.PostForm
	cfg := s.Config()
	i := formAccount(r, cfg)
	a := strconv.Itoa(i)
	if i < 0 {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	browse, ok1 := atoiRange(f.Get("browseMin"), 5, 720)
	video, ok2 := atoiRange(f.Get("videoMin"), 5, 720)
	allow, err1 := parseDomains(f.Get("allow"))
	block, err2 := parseDomains(f.Get("block"))
	bs, be := f.Get("bedStart"), f.Get("bedEnd")
	tz, ok3 := atoiRange(f.Get("tz"), -720, 840)
	if f.Get("tz") == "" {
		tz, ok3 = cfg.UTCOffsetMin, true
	}
	if _, ok := s.Bands.Get(f.Get("band")); !ok || !ok1 || !ok2 || !ok3 || !core.ValidOffset(tz) || err1 != nil || err2 != nil || !core.ValidHHMM(bs) || !core.ValidHHMM(be) {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "limits")
		return
	}
	// Weekend and homework time (P2-160): checked only when switched on; when
	// off, good values are kept for next time.
	old := cfg.Accounts[i].Settings
	wk := old.Weekend
	wk.On = f.Get("weekendOn") == "on"
	wb, okb := atoiRange(f.Get("wBrowseMin"), 5, 720)
	wv, okv := atoiRange(f.Get("wVideoMin"), 5, 720)
	wbs, wbe := f.Get("wBedStart"), f.Get("wBedEnd")
	wOK := okb && okv && core.ValidHHMM(wbs) && core.ValidHHMM(wbe)
	if wOK {
		wk.BrowseMin, wk.VideoMin, wk.Bedtime = wb, wv, core.Bedtime{Start: wbs, End: wbe}
	}
	hw := old.Homework
	hw.On = f.Get("homeworkOn") == "on"
	hs, he := f.Get("hwStart"), f.Get("hwEnd")
	hOK := core.ValidHHMM(hs) && core.ValidHHMM(he) && hs < he
	if hOK {
		hw.Start, hw.End = hs, he
	}
	if (wk.On && !wOK) || (hw.On && !hOK) {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "limits")
		return
	}
	sid := cfg.Accounts[i].SID
	err := s.updateForm(r, func(c *core.Config) error {
		j := indexOfSID(c, sid)
		if j < 0 {
			return errors.New("account gone")
		}
		c.UTCOffsetMin = tz
		st := &c.Accounts[j].Settings
		st.Band, st.BrowseMin, st.VideoMin = f.Get("band"), browse, video
		if !canStudy(st.Band) {
			st.StudyEnabled = false
		}
		if !teen(st.Band) {
			st.StudyOnline = false
		}
		st.Bedtime = core.Bedtime{Start: bs, End: be}
		st.Allow, st.Block = allow, block
		for _, d := range allow {
			st.Block = removeStr(st.Block, d)
		}
		st.FocusMode = f.Get("focusMode") == "on"
		if f.Get("videoVoiceSetting") == "1" {
			st.VideoVoiceOff = f.Get("videoVoice") != "on"
		}
		if f.Get("learningSettings") == "1" {
			st.ScreenedOnly = f.Get("screenedOnly") == "on"
			st.ShowPlayback = f.Get("showPlayback") == "on"
			st.BlockAI = f.Get("blockAI") == "on"
			st.FinishSelf = f.Get("finishSelf") == "on"
			st.BibleAllowed = f.Get("bibleAllowed") == "on"
		}
		st.Adblock = f.Get("adblock") == "on"
		st.FamilyDNSOff = f.Get("familyDns") != "on"
		st.Weekend, st.Homework = wk, hw
		st.SearchesOff = f.Get("searches") != "on"
		st.TopicsOff = f.Get("topics") != "on"
		if f.Get("optionalTopics") == "1" {
			st.OptIn = map[string]bool{}
			for _, key := range core.OptionalCats {
				st.OptIn[key] = f.Get("cat_"+key) == "on"
			}
		}
		st.CatsOff = nil
		for _, k := range core.CatKeys {
			if f.Get("cat_"+k) != "on" {
				if st.CatsOff == nil {
					st.CatsOff = map[string]bool{}
				}
				st.CatsOff[k] = true
			}
		}
		return nil
	})
	if err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "limits")
		return
	}
	s.playbackToday(cfg.Accounts[i], "")
	s.redirect(w, r, lang, "ok", "saved", "a", a, "sec", "limits")
}

func (s *Server) handleDefaults(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	sid := cfg.Accounts[i].SID
	err := s.updateForm(r, func(c *core.Config) error {
		j := indexOfSID(c, sid)
		if j < 0 {
			return errors.New("account gone")
		}
		st := &c.Accounts[j].Settings
		b, ok := s.Bands.Get(st.Band)
		if !ok {
			return errors.New("band")
		}
		st.BrowseMin, st.VideoMin = b.BrowseMin, b.VideoMin
		st.Bedtime = core.Bedtime{Start: b.Bedtime.Start, End: b.Bedtime.End}
		return nil
	})
	a := strconv.Itoa(i)
	if err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "limits")
		return
	}
	s.redirect(w, r, lang, "ok", "saved", "a", a, "sec", "limits")
}

func (s *Server) handleAccounts(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	f := r.PostForm
	if s.WholeComputer {
		s.redirect(w, r, lang, "err", "bad_input", "sec", "accounts")
		return
	}
	everyone := f.Get("everyone") == "on"
	known := map[string]LocalAccount{}
	if s.LocalAccounts != nil {
		for _, la := range s.LocalAccounts() {
			known[la.SID] = la
		}
	}
	var picked []string
	for _, sid := range f["sid"] {
		if _, ok := known[sid]; ok && core.ValidSID(sid) && !containsStr(picked, sid) {
			picked = append(picked, sid)
		}
	}
	if !everyone && len(picked) == 0 {
		s.redirect(w, r, lang, "err", "no_accounts", "sec", "accounts")
		return
	}
	err := s.updateForm(r, func(c *core.Config) error {
		base := c.Accounts[0].Settings
		old := map[string]core.Account{}
		for _, a := range c.Accounts {
			old[a.SID] = a
		}
		var next []core.Account
		if everyone {
			c.Mode = core.ModeAll
			a, ok := old[core.AllSID]
			if !ok {
				a = core.Account{SID: core.AllSID, Name: "*", Token: core.NewToken(), Settings: base}
			}
			next = []core.Account{a}
		} else {
			c.Mode = core.ModeUsers
			for _, sid := range picked {
				a, ok := old[sid]
				if !ok {
					a = core.Account{SID: sid, Name: known[sid].Name, Token: core.NewToken(), Settings: base}
				}
				next = append(next, a)
			}
		}
		c.Accounts = next
		return nil
	})
	if err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "sec", "accounts")
		return
	}
	s.redirect(w, r, lang, "ok", "saved", "sec", "accounts")
}

func (s *Server) handleChangePin(w http.ResponseWriter, r *http.Request, lang string, ss *session, _ string) {
	f := r.PostForm
	cfg := s.Config()
	ok, left, retry, err := s.Lock.VerifyKey("parent", cfg.Pin, f.Get("pinNow"))
	if errors.Is(err, core.ErrLocked) {
		s.redirect(w, r, lang, "err", "locked", "wait", strconv.Itoa(int(retry.Minutes()+0.999)), "sec", "pin")
		return
	}
	if !ok {
		s.redirect(w, r, lang, "err", "wrong_pin", "left", strconv.Itoa(left), "sec", "pin")
		return
	}
	p1, p2 := f.Get("pinNew"), f.Get("pinAgain")
	if p1 != p2 || !core.ValidPin(p1) {
		s.redirect(w, r, lang, "err", "pin_mismatch", "sec", "pin")
		return
	}
	h, err := core.HashPin(p1)
	if err != nil {
		s.redirect(w, r, lang, "err", "pin_mismatch", "sec", "pin")
		return
	}
	if err := s.updateForm(r, func(c *core.Config) error { c.Pin = h; return nil }); err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "sec", "pin")
		return
	}
	// The old generation cannot regain access, even if the parent reuses
	// the same digits. Only the browser that verified the PIN gets a new cookie.
	s.sessMu.Lock()
	clear(s.sessions)
	clear(s.lessons)
	s.sessMu.Unlock()
	tok, _ := s.addSession(false, ss.account, h.Salt)
	setCookie(w, sessionCookie, tok, 0)
	s.redirect(w, r, lang, "ok", "pin_changed", "sec", "pin")
}

// handlePause starts or ends "Pause the internet" (P2-160, F2).
func (s *Server) handlePause(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	a := strconv.Itoa(i)
	now := s.now()
	until := ""
	switch d := r.PostForm.Get("dur"); d {
	case "30", "60", "120":
		n, _ := strconv.Atoi(d)
		until = now.Add(time.Duration(n) * time.Minute).Format(time.RFC3339)
	case "tomorrow":
		until = core.NextMorning(now).Format(time.RFC3339)
	case "resume":
	default:
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "pause")
		return
	}
	sid := cfg.Accounts[i].SID
	err := s.updateForm(r, func(c *core.Config) error {
		j := indexOfSID(c, sid)
		if j < 0 {
			return errors.New("account gone")
		}
		c.Accounts[j].PauseRevision = c.SettingsVersion + 1
		c.Accounts[j].PauseUntil = until
		return nil
	})
	if err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "pause")
		return
	}
	if until != "" {
		s.pagePasses.endUsed(sid)
	}
	s.redirect(w, r, lang, "ok", "pause_saved", "a", a, "sec", "pause")
}

// handleNews turns news from RaiseSteady on or off, or hides one note
// (P2-252). Turning on reads nothing here; the page reads on its next open.
func (s *Server) handleNews(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	f := r.PostForm
	cfg := s.Config()
	a := "0"
	if i := formAccount(r, cfg); i >= 0 {
		a = strconv.Itoa(i)
	}
	act, id := f.Get("action"), f.Get("id")
	if act != "on" && act != "off" && !(act == "hide" && core.ValidNewsID(id)) {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "news")
		return
	}
	err := s.updateForm(r, func(c *core.Config) error {
		switch act {
		case "on":
			c.News = core.NewsOn
		case "off":
			c.News = core.NewsOff
		case "hide":
			for _, h := range c.NewsHidden {
				if h == id {
					return nil
				}
			}
			c.NewsHidden = append(c.NewsHidden, id)
			if n := len(c.NewsHidden) - core.MaxNewsHidden; n > 0 {
				c.NewsHidden = append([]string(nil), c.NewsHidden[n:]...)
			}
		}
		return nil
	})
	if err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "news")
		return
	}
	s.redirect(w, r, lang, "ok", "saved", "a", a, "sec", "news")
}

// newsView is one note as the parent page shows it.
type newsView struct {
	ID, Title, Link string
	Lines           []string
}

// fillUpdate writes the version line and returns the expected extension
// version. Desktop binaries may include a commit suffix, e.g. 0.5.0+abcdef.
func (s *Server) fillUpdate(d *pageData, lang string) string {
	if s.Update == nil {
		return ""
	}
	st := s.Update()
	when := func(t time.Time) string {
		if t.IsZero() {
			return T(lang, "upd_never")
		}
		return t.In(s.now().Location()).Format("2006-01-02 15:04")
	}
	d.UpdateLine = fmt.Sprintf(T(lang, "upd_line"), st.Version, when(st.LastCheck), when(st.LastUpdate))
	d.UpdateFailing = st.Failing
	version, _, _ := strings.Cut(strings.TrimPrefix(st.Version, "v"), "+")
	if !extensionVersionRe.MatchString(version) {
		return ""
	}
	return version
}

// fillNews fills the news box. Nothing is read unless the parent chose "on".
func (s *Server) fillNews(d *pageData, cfg core.Config, lang string) {
	if s.News == nil {
		return
	}
	d.NewsBox = true
	if cfg.News != core.NewsOn {
		d.NewsAsk = true
		return
	}
	if blog, ok := s.News.(interface{ Blog(string) []news.Item }); ok {
		d.BlogURL = "https://raisesteady.com/blogs"
		if lang == "ka" || lang == "ru" {
			d.BlogURL = "https://raisesteady.com/" + lang + "/blogs"
		}
		d.Blog = news.Visible(blog.Blog(lang), s.now().Format("2006-01-02"), cfg.NewsHidden)
		if len(d.Blog) > 3 {
			d.Blog = d.Blog[:3]
		}
	}
	for _, it := range news.Visible(s.News.Items(), s.now().Format("2006-01-02"), cfg.NewsHidden) {
		d.News = append(d.News, newsView{ID: it.ID, Title: it.TitleIn(lang), Lines: it.BodyLines(lang), Link: it.Link})
	}
}

// handleRequestAnswer answers one of the child's requests (P2-160, F6).
func (s *Server) handleRequestAnswer(w http.ResponseWriter, r *http.Request, lang string, ss *session, token string) {
	s.requestMu.Lock()
	defer s.requestMu.Unlock()
	f := r.PostForm
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	a := strconv.Itoa(i)
	sid := cfg.Accounts[i].SID
	if f.Get("answer") == "revoke-video" {
		if !s.videoPasses.revoke(cfg.Accounts[i], f.Get("id")) {
			s.redirect(w, r, lang, "err", "req_gone", "a", a, "sec", "requests")
			return
		}
		s.answers.note(sid, store.Request{Kind: "video", VideoID: f.Get("id")}, "revoked", s.now())
		s.Store.Refuse(sid, "revoked", "video", f.Get("id")) // until tomorrow, also after a restart (P2-418)
		_ = s.Store.Save()
		s.redirect(w, r, lang, "ok", "req_done", "a", a, "sec", "requests")
		return
	}
	if f.Get("answer") == "revoke-site" {
		if !s.sitePasses.revoke(sid, f.Get("id"), s.now()) {
			s.redirect(w, r, lang, "err", "req_gone", "a", a, "sec", "requests")
			return
		}
		s.answers.note(sid, store.Request{Kind: "site", Domain: f.Get("id")}, "revoked", s.now())
		s.Store.Refuse(sid, "revoked", "site", f.Get("id"))
		s.dropPendingPages(sid, f.Get("id"), "")
		_ = s.Store.Save()
		s.redirect(w, r, lang, "ok", "req_done", "a", a, "sec", "requests")
		return
	}
	if f.Get("answer") == "revoke-page" {
		p, ok := s.pagePasses.take(sid, f.Get("id"), s.now())
		if !ok {
			s.redirect(w, r, lang, "err", "req_gone", "a", a, "sec", "requests")
			return
		}
		q := store.Request{Kind: "site", Domain: p.Domain, PageOnce: true, Path: p.Path}
		s.answers.note(sid, q, "revoked", s.now())
		s.Store.Refuse(sid, "revoked", refusalItem(q)...)
		s.dropPendingPages(sid, p.Domain, p.Path)
		_ = s.Store.Save()
		s.redirect(w, r, lang, "ok", "req_done", "a", a, "sec", "requests")
		return
	}
	var req *store.Request
	for _, q := range s.Store.Requests(sid) {
		if q.ID == f.Get("id") {
			q := q
			req = &q
		}
	}
	ans := f.Get("answer")
	if req == nil {
		s.redirect(w, r, lang, "err", "req_gone", "a", a, "sec", "requests")
		return
	}
	if req.Kind == "video" && (ans == "video15" || ans == "supervise") {
		if key := s.videoWait(cfg.Accounts[i], s.now()); key != "" {
			s.redirect(w, r, lang, "err", key, "a", a, "sec", "requests")
			return
		}
	}
	if req.Kind == "video" && ans == "supervise" && videoIDPattern.MatchString(req.VideoID) {
		s.handoff(w, r, lang, ss, token, cfg, i, "together", req.VideoID, func() bool {
			_, ok := s.Store.TakeRequest(sid, req.ID)
			if ok {
				if old := s.videoPasses.active(cfg.Accounts[i], s.now()); old != nil {
					s.videoPasses.revoke(cfg.Accounts[i], old.VideoID)
				}
				s.answers.note(sid, *req, "approved", s.now())
			}
			return ok
		})
		return
	}
	if req.Kind == "time" && strings.HasPrefix(ans, "finish-") {
		n, _ := strconv.Atoi(strings.TrimPrefix(ans, "finish-"))
		if !s.startFinish(cfg.Accounts[i], f.Get("day"), n, false, req.ID) {
			s.redirect(w, r, lang, "err", "finishGone", "a", a, "sec", "requests")
			return
		}
		s.redirect(w, r, lang, "ok", "req_done", "a", a, "sec", "requests")
		return
	}
	// "Allow until 16:05" and "Allow this page once" grant exactly the time the form showed: shorter if the
	// page sat open, never past an hour from now or midnight, and an out-of-date form changes nothing (G11).
	// Neither beats a pause, bedtime, homework time or a used-up day (P2-418): the request then waits.
	var until time.Time
	if req.Kind == "site" && (ans == "hour" || ans == "page") {
		ms, err := strconv.ParseInt(f.Get("until"), 10, 64)
		until = time.UnixMilli(ms).In(s.now().Location())
		if err != nil || !until.After(s.now()) {
			s.redirect(w, r, lang, "err", "stale", "a", a, "sec", "requests")
			return
		}
		if end := siteEnd(s.now()); until.After(end) {
			until = end
		}
		if key := s.siteWait(cfg.Accounts[i], s.now()); key != "" {
			s.redirect(w, r, lang, "err", key, "a", a, "sec", "requests")
			return
		}
	}
	switch {
	case ans == "no":
	case req.Kind == "site" && ans == "allow":
	case req.Kind == "site" && ans == "hour":
	case req.Kind == "site" && ans == "page" && req.PageOnce:
	case req.Kind == "video" && ans == "video15" && videoIDPattern.MatchString(req.VideoID):
	case req.Kind == "time" && (ans == "15" || ans == "30"):
	default:
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "requests")
		return
	}
	if _, ok := s.Store.TakeRequest(sid, req.ID); !ok {
		s.redirect(w, r, lang, "err", "req_gone", "a", a, "sec", "requests")
		return
	}
	if ans == "no" {
		s.answers.note(sid, *req, "declined", s.now())
		s.Store.Refuse(sid, "declined", refusalItem(*req)...) // until tomorrow, also after a restart (P2-418)
		if req.Kind == "site" && !req.PageOnce {
			s.dropPendingPages(sid, req.Domain, "")
		}
	} else {
		s.answers.note(sid, *req, "approved", s.now())
	}
	switch ans {
	case "video15":
		s.videoPasses.issue(cfg.Accounts[i], req.VideoID, s.now())
	case "page":
		s.pagePasses.issue(sid, pagePass{Ref: req.Ref, Domain: req.Domain, Path: req.Path, Until: until})
	case "hour":
		s.sitePasses.issue(sid, req.Domain, until, cfg.Accounts[i].Block)
	case "allow":
		err := s.updateForm(r, func(c *core.Config) error {
			j := indexOfSID(c, sid)
			if j < 0 {
				return errors.New("account gone")
			}
			st := &c.Accounts[j]
			st.Block = removeStr(st.Block, req.Domain)
			if !containsStr(st.Allow, req.Domain) {
				st.Allow = append(st.Allow, req.Domain)
			}
			return nil
		})
		if err != nil {
			s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "requests")
			return
		}
	case "15", "30":
		n, _ := strconv.Atoi(ans)
		s.Store.AddExtra(sid, n)
	}
	_ = s.Store.Save()
	s.redirect(w, r, lang, "ok", "req_done", "a", a, "sec", "requests")
}

// handleApps saves the game time and each PC app's choice (P2-160, F5). Only
// choices that differ from the default are kept, so a new age band still
// moves the defaults.
func (s *Server) handleApps(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	f := r.PostForm
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	a := strconv.Itoa(i)
	gm, ok := atoiRange(f.Get("gameMin"), 0, 720)
	if !ok {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "apps")
		return
	}
	acct := cfg.Accounts[i]
	choices := map[string]string{}
	for _, app := range s.Apps {
		if app.Kind == "assistant" {
			continue
		}
		v := f.Get("app_" + app.ID)
		switch v {
		case core.AppAllowed, core.AppGame, core.AppBlocked:
		case "":
			v = acct.AppMode(app, s.Bands)
		default:
			s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "apps")
			return
		}
		if v != core.DefaultAppMode(app, acct.Band, s.Bands) {
			choices[app.ID] = v
		}
	}
	sid := acct.SID

	err := s.updateForm(r, func(c *core.Config) error {
		j := indexOfSID(c, sid)
		if j < 0 {
			return errors.New("account gone")
		}
		st := &c.Accounts[j].Settings
		st.GameMin = nil
		if b, ok := s.Bands.Get(st.Band); !ok || b.VideoMin != gm {
			st.GameMin = &gm
		}
		st.Apps = nil
		if len(choices) > 0 {
			st.Apps = choices
		}
		return nil
	})
	if err != nil {
		s.redirect(w, r, lang, "err", "bad_input", "a", a, "sec", "apps")
		return
	}
	if gm > acct.GameMinutes(s.Bands) {
		s.Store.ResetGameWarned(sid)
	}
	s.redirect(w, r, lang, "ok", "saved", "a", a, "sec", "apps")
}

// view types for the template

type bandOpt struct {
	ID, Label string
	Selected  bool
}

type acctTab struct {
	Index   int
	Name    string
	Current bool
}

type acctOpt struct {
	SID, Name      string
	Admin, Checked bool
}

type reasonCount struct {
	Key   string
	Count int
}

type tzOpt struct {
	Value    int
	Label    string
	Selected bool
}

type browserView struct {
	Name, Account, State, Text string
	Detail                     string
	Attention                  bool
	// P2-416: ok, outdated, mismatch, unknown, missing, stale, waiting or unsupported;
	// its short name; the steps that fix it (none when it is ok).
	Kind, Label string
	Fix         []string
}

// Keep connection status separate from version parity. A recent report
// records contact only. It cannot prove enforcement in a running browser.
// browserRow is one browser's line on the parent page: its state, the version check and,
// since P2-416, what kind of problem it has and the steps that fix it.
func browserRow(b BrowserStatus, expected, lang string) (browserView, bool) {
	v, ok := browserText(b, expected, lang)
	if ok && b.ClosedFolder == "" && !b.Flatpak {
		fillFix(&v, b, expected, lang)
	}
	return v, ok
}

func browserText(b BrowserStatus, expected, lang string) (browserView, bool) {
	v := browserView{Name: b.Name, Account: b.Account, State: b.State}
	if v.Account == core.AllSID {
		v.Account = ""
	}
	ago := T(lang, "ago_now")
	if b.AgoMin >= 1 {
		ago = fmt.Sprintf(T(lang, "ago_min"), b.AgoMin)
	}
	if b.LastContact != "" {
		ago += " (" + b.LastContact + ")"
	}
	if b.ClosedFolder != "" {
		v.Text, v.Attention = fmt.Sprintf(T(lang, "closedFolder"), b.ClosedFolder), true
		return v, true
	}
	if b.Flatpak {
		v.Text, v.Attention = T(lang, "flatpakPolicy"), true
		return v, true
	}
	switch b.State {
	case "unverified":
		v.Text, v.Attention = T(lang, "policy_incomplete"), true
		return v, true
	case "active":
		v.Text = fmt.Sprintf(T(lang, "st_active"), ago)
	case "set":
		v.Attention = true
		if b.AgoMin == 0 {
			v.Text, v.Detail = T(lang, "st_set"), T(lang, "ext_open")
			return v, true
		}
		v.Text = fmt.Sprintf(T(lang, "ext_stale"), ago)
	case "waiting":
		v.Text, v.Detail, v.Attention = T(lang, "st_waiting"), T(lang, "ext_open"), true
		if b.LastContact != "" {
			v.Text += " · " + fmt.Sprintf(T(lang, "ext_stale"), ago)
		}
		return v, true
	case "closed":
		v.Text, v.Detail, v.Attention = T(lang, "st_closed"), T(lang, "ext_supported"), true
		return v, true
	default:
		return browserView{}, false
	}
	switch {
	case b.ExtensionVersion == "":
		v.Detail, v.Attention = T(lang, "ext_unknown"), true
	case expected == "":
		v.Detail, v.Attention = fmt.Sprintf(T(lang, "ext_dev"), b.ExtensionVersion), true
	case b.ExtensionVersion != expected:
		v.Detail, v.Attention = fmt.Sprintf(T(lang, "ext_mismatch"), b.ExtensionVersion, expected), true
	default:
		v.Detail = fmt.Sprintf(T(lang, "ext_match"), b.ExtensionVersion)
	}
	if b.State == "set" {
		v.Detail += " " + T(lang, "ext_open")
	}
	return v, true
}

type reqView struct {
	Finish           *store.Finish
	Account          int
	ID, Kind, Domain string
	VideoID          string
	Text, Note, When string
	Hour             bool   // a site request: offer "Allow until" first (G11)
	Until            string // its end as the button shows it, 15:04
	UntilMs          int64  // the same end, sent back with the answer
	PageOnce         bool   // a request for one page: offer "Allow this page once" first (P2-418)
	Page             string // that page as the parent sees it: site and path, never a query
}

type appOpt struct {
	Value, Label string
	Selected     bool
}

type appView struct {
	ID, Name, AgeNote string
	Opts              []appOpt
}

type dayRow struct {
	store.DayReport
	Picked bool
}

type countView struct {
	Name  string
	Count int
}

type dayRuleView struct {
	On                  bool
	BrowseMin, VideoMin int
	Start, End          string
}

// tzOffsets are the UTC offsets in use (minutes).
var tzOffsets = []int{-720, -660, -600, -570, -540, -480, -420, -360, -300, -240, -210, -180, -120, -60, 0, 60, 120, 180, 210, 240, 270, 300, 330, 345, 360, 390, 420, 480, 525, 540, 570, 600, 630, 660, 720, 765, 780, 840}

type pageData struct {
	Policies             []PolicyChoice
	AdminConnection      bool
	Rebuilt              []string
	PauseProof           string
	Forms                []formState
	SetupSnapshot        string
	Access               *AccessView
	IdleOptions          []int
	Finish               *store.Finish
	Tutor                tutorView
	Lang, AppName, Title string
	Langs                []struct{ Code, Name string }
	LoggedIn             bool
	CSRF                 string
	Msg, MsgKind, MsgSec string
	Account              int
	AccountName          string
	Tabs                 []acctTab
	Settings             core.Settings
	Bands                []bandOpt
	AllowText, BlockText string
	Report               []dayRow
	TopSites             []store.DomainTime
	ByReason             []reasonCount
	Browsers             []browserView
	TZ                   []tzOpt
	PinToday             string
	LocalAccounts        []acctOpt
	Everyone             bool
	WholeComputer        bool
	FirefoxFamilyLock    bool
	// 0.3.0 (P2-160)
	Requests      []reqView
	VideoPasses   []reqView
	SitePasses    []reqView
	PagePasses    []reqView // pages allowed once (P2-418)
	MultiAccounts bool
	Paused        bool
	PausedText    string
	Weekend       dayRuleView
	Homework      dayRuleView
	SearchesOn    bool
	Today         store.DayReport
	Playing       []string
	CheckBrowser  bool
	GameMin       int
	Apps          []appView
	Day           string
	DayApps       []countView
	AppsClosedDay string
	Subjects      []countView // searches of the last seven days by subject, in groups of five
	SubjectsState string      // whether they are counted now
	HasWords      bool        // words from before 0.9.0 are still kept
	WordsOpen     bool        // the parent asked to see them
	WordDays      []store.DayDetail
	// The first-run form (P2-194)
	Setup       bool
	Terms       []termBlock
	SetupAgree  bool
	SetupDNS    bool
	SetupAdmins string
	SetupNews   bool
	// News from RaiseSteady (P2-252)
	NewsBox bool // the box is on the page
	NewsAsk bool // not chosen yet or off: explanation and "Turn on"
	News    []newsView
	Blog    []news.Item
	BlogURL string
	// The self-updater (P2-260)
	UpdateLine    string
	UpdateFailing bool
	// Right now (P2-416)
	Now *nowView
	// Ready is "Check this computer before subscribing" in the Guard AI card (P2-416).
	Ready *readyView
}

func (s *Server) handleParent(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	q := r.URL.Query()
	lang := pickLang(r)
	if l := q.Get("lang"); validLang(l) {
		setCookie(w, "kg_lang", l, 365*24*3600)
	}
	cfg := s.Config()
	d := pageData{Lang: lang, AppName: core.AppName, Title: T(lang, "title"), Langs: Langs, WholeComputer: s.WholeComputer}
	// Messages come only from our fixed keys, never from the query text itself.
	if k := q.Get("err"); k != "" {
		d.MsgKind = "err"
		switch k {
		case "wrong_pin":
			n, _ := atoiRange(q.Get("left"), 0, core.MaxTries)
			d.Msg = fmt.Sprintf(T(lang, "wrong_pin"), n)
		case "locked":
			n, _ := atoiRange(q.Get("wait"), 0, 60)
			d.Msg = fmt.Sprintf(T(lang, "locked"), n)
		case "changed", "policyReviewError", "stale", "signed_out", "bad_input", "not_saved", "no_accounts", "pin_mismatch", "req_gone", "passInvalid", "finishGone", "accessError", "words_kept",
			"req_wait_pause", "req_wait_bed", "req_wait_hw", "req_wait_time",
			"req_wait_site_pause", "req_wait_site_bed", "req_wait_site_hw", "req_wait_site_time":
			d.Msg = T(lang, k)
		default:
			d.MsgKind = ""
		}
	} else if k := q.Get("ok"); k == "saved" || k == "pin_changed" || k == "req_done" || k == "pause_saved" || k == "setup_done" || k == "access_parent" || k == "access_together" || k == "access_child" || k == "words_deleted" {
		d.MsgKind, d.Msg = "ok", T(lang, k)
	}
	switch sec := q.Get("sec"); sec {
	case "limits", "accounts", "pin", "pause", "requests", "apps", "setup", "news", "tutor", "now", "browsers", "ready", "words":
		d.MsgSec = sec
	}
	if cfg.SetupPending {
		if !s.canSetup(w, r, lang, cfg) {
			return
		}
		d.SetupSnapshot = fingerprint(cfg, -1, "setup")
		s.setupPage(w, r, d, lang)
		return
	}
	_, sess := s.session(r)
	s.htmlHeaders(w)
	if sess == nil {
		d.MsgSec = "login"
		_ = pageTmpl.Execute(w, d)
		return
	}
	if s.ReviewPolicies != nil {
		d.Policies = s.ReviewPolicies()
		d.AdminConnection = s.canReview(r)
	}
	if s.RebuiltPolicies != nil {
		d.Rebuilt = s.RebuiltPolicies()
	}
	d.Forms = formStates(cfg)
	d.LoggedIn, d.CSRF = true, sess.csrf
	i, ok := atoiRange(q.Get("a"), 0, len(cfg.Accounts)-1)
	if !ok {
		i = 0
	}
	acct := cfg.Accounts[i]
	d.Account, d.Settings = i, acct.Settings
	d.PauseProof = s.pauseText(acct, lang)
	if q.Get("ok") == "saved" && s.PolicyState != nil {
		state := s.PolicyState()
		d.Msg = T(lang, state)
		if state == "policyFailed" {
			d.MsgKind = "err"
		}
	}
	if d.WholeComputer && d.Settings.FamilyDNSOff && s.FirefoxFamilyLock != nil {
		d.FirefoxFamilyLock = s.FirefoxFamilyLock()
	}
	for minutes := 1; minutes <= 30; minutes++ {
		d.IdleOptions = append(d.IdleOptions, minutes)
	}
	d.Access = s.Access.View(cfg, cfg.Accounts[i], s.now())
	d.Tutor = s.tutorView(cfg, i)
	d.Finish = s.Store.Today(acct.SID).Finish(acct, s.now())
	d.AccountName = acct.Name
	if acct.SID == core.AllSID {
		d.AccountName = T(lang, "everyone")
		d.Everyone = true
	}
	d.WholeComputer = s.WholeComputer
	for j, a := range cfg.Accounts {
		name := a.Name
		if a.SID == core.AllSID {
			name = T(lang, "everyone")
		}
		d.Tabs = append(d.Tabs, acctTab{Index: j, Name: name, Current: j == i})
	}
	if len(d.Tabs) < 2 {
		d.Tabs = nil
	}
	for _, b := range s.Bands.List {
		d.Bands = append(d.Bands, bandOpt{ID: b.ID, Label: fmt.Sprintf(T(lang, "years"), strings.ReplaceAll(b.ID, "-", "–")), Selected: b.ID == acct.Band})
	}
	d.AllowText = strings.Join(acct.Allow, "\n")
	d.BlockText = strings.Join(acct.Block, "\n")
	rep, top := s.Store.Report(acct.SID, 7)
	d.TopSites = top
	d.Today = rep[len(rep)-1]
	d.Day = d.Today.Day
	d.Playing = s.playbackToday(acct, "")
	for _, day := range rep {
		if day.Day == q.Get("day") {
			d.Day = day.Day
		}
	}
	tot := map[string]int{}
	for _, day := range rep {
		d.Report = append(d.Report, dayRow{DayReport: day, Picked: day.Day == d.Day})
		for r, c := range day.ByReason {
			tot[r] += c
		}
	}
	s.fillExtras(&d, cfg, i, lang)
	s.fillSubjects(&d, acct, lang, q.Get("words") == "1")
	s.fillNews(&d, cfg, lang)
	expectedExtension := s.fillUpdate(&d, lang)
	for _, r := range Reasons {
		if tot[r] > 0 {
			d.ByReason = append(d.ByReason, reasonCount{Key: "reason_" + r, Count: tot[r]})
		}
	}
	if s.Browsers != nil {
		for _, b := range s.Browsers() {
			if !rowFor(b, acct) {
				continue // never mix one account's browsers into another's page (P2-416)
			}
			if v, ok := browserRow(b, expectedExtension, lang); ok {
				d.CheckBrowser = d.CheckBrowser || v.Attention
				d.Browsers = append(d.Browsers, v)
			}
		}
	}
	s.fillNow(&d, cfg, i, lang, q.Get("ok") == "rechecked")
	s.fillReady(&d, cfg, i, lang)
	found := false
	for _, o := range tzOffsets {
		d.TZ = append(d.TZ, tzOpt{Value: o, Label: core.FormatOffset(o), Selected: o == cfg.UTCOffsetMin})
		found = found || o == cfg.UTCOffsetMin
	}
	if !found {
		d.TZ = append(d.TZ, tzOpt{Value: cfg.UTCOffsetMin, Label: core.FormatOffset(cfg.UTCOffsetMin), Selected: true})
	}
	if n, last := s.Lock.Today(); n > 0 {
		d.PinToday = fmt.Sprintf(T(lang, "pin_today"), n, last.In(core.Zone(cfg.UTCOffsetMin)).Format("15:04"))
	}
	protected := map[string]bool{}
	for _, a := range cfg.Accounts {
		protected[a.SID] = true
	}
	if s.LocalAccounts != nil {
		for _, la := range s.LocalAccounts() {
			d.LocalAccounts = append(d.LocalAccounts, acctOpt{SID: la.SID, Name: la.Name, Admin: la.Admin, Checked: protected[la.SID]})
		}
	}
	_ = pageTmpl.Execute(w, d)
}

// fillExtras adds the 0.3.0 parts of the page (P2-160): requests, pause,
// weekend, homework, searches, PC apps and the picked day's detail.
func (s *Server) fillExtras(d *pageData, cfg core.Config, i int, lang string) {
	now := s.now()
	acct := cfg.Accounts[i]
	d.MultiAccounts = len(cfg.Accounts) > 1
	for j, a := range cfg.Accounts {
		name := a.Name
		if a.SID == core.AllSID || name == "" {
			name = T(lang, "your_child")
		}
		if pass := s.videoPasses.active(a, now); pass != nil {
			until := time.UnixMilli(pass.Until).In(now.Location()).Format("15:04")
			d.VideoPasses = append(d.VideoPasses, reqView{Account: j, VideoID: pass.VideoID, Text: fmt.Sprintf(T(lang, "video_active"), name, until)})
		}
		for _, p := range s.openSites(a, now) {
			d.SitePasses = append(d.SitePasses, reqView{Account: j, Domain: p.Site, Text: fmt.Sprintf(T(lang, "site_active"), name, p.Site, p.Until.In(now.Location()).Format("15:04"))})
		}
		for _, p := range s.pagePasses.active(a.SID, now) {
			d.PagePasses = append(d.PagePasses, reqView{Account: j, ID: p.Ref, Page: p.Domain + p.Path, Text: fmt.Sprintf(T(lang, "page_active"), name, p.Until.In(now.Location()).Format("15:04"))})
		}
		for _, q := range s.Store.Requests(a.SID) {
			v := reqView{Account: j, ID: q.ID, Kind: q.Kind, Domain: q.Domain, When: q.At.In(now.Location()).Format("2006-01-02 15:04")}
			if q.Kind == "site" {
				v.Text = fmt.Sprintf(T(lang, "req_site"), name, q.Domain)
				if q.PageOnce {
					v.Text, v.PageOnce, v.Page = fmt.Sprintf(T(lang, "req_page"), name), true, q.Domain+q.Path
				}
				end := siteEnd(now)
				v.Hour, v.Until, v.UntilMs = true, end.Format("15:04"), end.UnixMilli()
			} else if q.Kind == "video" {
				v.VideoID = q.VideoID
				v.Text = fmt.Sprintf(T(lang, "req_video"), name)
			} else {
				v.Text = fmt.Sprintf(T(lang, "req_time"), name)
				v.Finish = s.Store.Today(a.SID).Finish(a, now)
			}
			if q.Note != "" {
				v.Note = fmt.Sprintf(T(lang, "req_note"), q.Note)
			}
			d.Requests = append(d.Requests, v)
		}
	}
	st := acct.Settings
	if p, until := st.PausedAt(now); p {
		d.Paused = true
		when := until.Format("15:04")
		if store.DayKey(until) != store.DayKey(now) {
			when = until.Format("2006-01-02 15:04")
		}
		d.PausedText = fmt.Sprintf(T(lang, "pause_on"), when)
	}
	d.Weekend = dayRuleView{On: st.Weekend.On, BrowseMin: st.Weekend.BrowseMin, VideoMin: st.Weekend.VideoMin, Start: st.Weekend.Bedtime.Start, End: st.Weekend.Bedtime.End}
	if d.Weekend.BrowseMin == 0 || !core.ValidHHMM(d.Weekend.Start) || !core.ValidHHMM(d.Weekend.End) {
		// Not set yet: start from the school-day values.
		d.Weekend = dayRuleView{On: st.Weekend.On, BrowseMin: st.BrowseMin, VideoMin: st.VideoMin, Start: st.Bedtime.Start, End: st.Bedtime.End}
	}
	d.Homework = dayRuleView{On: st.Homework.On, Start: st.Homework.Start, End: st.Homework.End}
	if !core.ValidHHMM(d.Homework.Start) || !core.ValidHHMM(d.Homework.End) {
		d.Homework.Start, d.Homework.End = "16:00", "18:00"
	}
	d.SearchesOn = !st.SearchesOff
	d.GameMin = st.GameMinutes(s.Bands)
	for _, app := range s.Apps {
		if app.Kind == "assistant" {
			continue
		}
		mode := st.AppMode(app, s.Bands)
		v := appView{ID: app.ID, Name: app.Name}
		if app.Kind == "chat" && app.MinAge > 0 {
			v.AgeNote = fmt.Sprintf(T(lang, "app_min_age"), app.MinAge)
		}
		for _, m := range []string{core.AppAllowed, core.AppGame, core.AppBlocked} {
			v.Opts = append(v.Opts, appOpt{Value: m, Label: T(lang, "app_"+m), Selected: m == mode})
		}
		d.Apps = append(d.Apps, v)
	}
	det := s.Store.Detail(acct.SID, d.Day)
	for _, c := range det.AppsClosed {
		name := c.Key
		for _, app := range s.Apps {
			if app.ID == c.Key {
				name = app.Name
			}
		}
		d.DayApps = append(d.DayApps, countView{Name: name, Count: c.Count})
	}
	d.AppsClosedDay = fmt.Sprintf(T(lang, "apps_closed_day"), d.Day)
}
