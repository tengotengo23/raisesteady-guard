package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"raisesteady-guard/agent/internal/core"
	"time"
)

// Parent-launched lessons remain usable during browser store rollouts.
// One short-lived capability permits study turns only. Neither the managed
// browser credential nor the adult session is given to the new page.
var lessonShell, _ = webFS.ReadFile("web/study-shell.html")

type lessonGrant struct {
	token     string
	version   int
	expires   time.Time
	window    grantWindow
	offline   bool
	sid, band string
	cats      map[string]bool
}

func (s *Server) launchLesson(w http.ResponseWriter, r *http.Request, lang string, ss *session, tok string) {
	c := s.Config()
	i := formAccount(r, c)
	mode := r.PostForm.Get("mode")
	if mode == "manage" && i >= 0 && !c.SetupPending && TutorKey != "off" && offlineReady() {
		offlinePage(w, lang, "", nil, nil)
		return
	}
	if mode != "" && (mode != "offline" || !offlineReady()) {
		http.Error(w, "unavailable", 403)
		return
	}
	if i < 0 || len(lessonShell) == 0 {
		http.Error(w, "unavailable", 403)
		return
	}
	now := s.now()
	state := s.studyStatus(c, i, now)
	if state == nil || (mode == "offline" && c.Accounts[i].BlockAI) {
		http.Error(w, "unavailable", 403)
		return
	}
	key, nonce := core.NewToken(), core.NewToken()
	s.sessMu.Lock()
	if s.sessions[tok] != ss || !ss.window.valid(now, ss.exp) {
		s.sessMu.Unlock()
		http.Error(w, "unavailable", 403)
		return
	}
	clear(s.sessions)
	if s.lessons == nil {
		s.lessons = map[string]lessonGrant{}
	}
	for k, g := range s.lessons {
		if !g.window.valid(now, g.expires) || g.token == c.Accounts[i].Token || (!g.offline && g.version != state.Version) {
			s.releaseOffline(k)
			delete(s.lessons, k)
		}
	}
	a := c.Accounts[i]
	s.lessons[key] = lessonGrant{token: a.Token, sid: a.SID, band: a.Band, cats: a.Cats(), version: state.Version, expires: now.Add(20 * time.Minute), window: newGrantWindow(now, 20*time.Minute), offline: mode == "offline"}
	s.sessMu.Unlock()
	setCookie(w, sessionCookie, "", -1)
	s.htmlHeaders(w)
	if mode == "offline" {
		state.Online = false
		offlinePage(w, lang, key, state, c.Accounts[i].Cats())
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	data, _ := json.Marshal(map[string]any{"lang": lang, "study": state, "grant": key})
	html := bytes.ReplaceAll(lessonShell, []byte("__NONCE__"), []byte(nonce))
	_, _ = w.Write(bytes.Replace(html, []byte("__LAUNCH__"), data, 1))
}

func (s *Server) lessonAction(w http.ResponseWriter, r *http.Request) {
	key := r.Header.Get("X-Study-Session")
	if r.Method != "POST" || !s.selfOrigin(r.Header.Get("Origin")) || !core.ValidToken(key) {
		jsonErr(w, 403, "unavailable")
		return
	}
	s.sessMu.Lock()
	g, ok := s.lessons[key]
	if !g.window.valid(s.now(), g.expires) {
		s.releaseOffline(key)
		delete(s.lessons, key)
		ok = false
	}
	end := r.URL.Path == "/study/end"
	if end {
		s.releaseOffline(key)
		delete(s.lessons, key)
	}
	s.sessMu.Unlock()
	if !ok {
		jsonErr(w, 403, "unavailable")
		return
	}
	if end {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Header.Get("Content-Type") != "application/json" || !s.allow("lesson/"+g.token) {
		jsonErr(w, 403, "unavailable")
		return
	}
	if r.URL.Path == "/study/policy" {
		s.currentOffline(w, r, key, g)
		return
	}
	if s.Config().SettingsVersion != g.version {
		jsonErr(w, 403, "unavailable")
		return
	}
	if r.URL.Path == "/study/reserve" {
		s.reserveOffline(w, r, key, g)
		return
	}
	if r.URL.Path == "/study/cancel" {
		if r.ContentLength != 0 || !s.finishOffline(key, false, nil, 0) {
			jsonErr(w, 403, "unavailable")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// Use the exact per-profile consent, time, body, quota and reporting
	// checks used by the extension. Always overwrite any client-supplied token.
	r.Header.Set("X-KG-Token", g.token)
	s.studyTurnRequest(w, r, g.offline)
}
