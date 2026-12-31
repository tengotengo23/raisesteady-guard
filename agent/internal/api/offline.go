package api

import (
	"encoding/json"
	"html/template"
	"maps"
	"net/http"
	"raisesteady-guard/agent/internal/core"
	"strings"
	"time"
)

// All executable assets are part of the native build. The optional installation
// is a pinned data file in the browser, never code loaded from a parent's file.
var localFiles = []string{
	"vectors.json", "llama.txt", "apache.txt", "math.js",
	"screen.js", "guard.js", "catalog.js", "strings.js", "pack.js", "worker.js", "engine.js", "engine.wasm", "wllama.txt", "offline.css",
	"rules/topics.js", "rules/topics.json", "rules/help-search.js", "rules/urgent-search.js", "rules/urgent-en.js", "rules/urgent-ka.js", "rules/urgent-ru.js", "rules/study-policy.js", "rules/support.json",
}

func offlineReady() bool {
	for _, name := range localFiles {
		f, err := webFS.Open("web/offline/" + name)
		if err != nil {
			return false
		}
		f.Close()
	}
	return true
}

func (s *Server) offlineRoutes(mux *http.ServeMux) {
	for _, name := range localFiles {
		mux.HandleFunc("GET /offline/"+name, func(w http.ResponseWriter, r *http.Request) {
			data, err := webFS.ReadFile("web/offline/" + name)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			mime := "text/javascript; charset=utf-8"
			switch {
			case strings.HasSuffix(name, ".json"):
				mime = "application/json"
			case strings.HasSuffix(name, ".wasm"):
				mime = "application/wasm"
			case strings.HasSuffix(name, ".css"):
				mime = "text/css; charset=utf-8"
			case strings.HasSuffix(name, ".txt"):
				mime = "text/plain; charset=utf-8"
			}
			w.Header().Set("Content-Type", mime)
			w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self'; base-uri 'none'")
			_, _ = w.Write(data)
		})
	}
}

var offlineTemplate = template.Must(template.New("offline").ParseFS(webFS, "web/offline/screen.html"))

func offlinePage(w http.ResponseWriter, lang, grant string, state *studyStatus, cats map[string]bool) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	stateJSON, _ := json.Marshal(state)
	catJSON, _ := json.Marshal(cats)
	var support map[string]map[string]string
	data, _ := webFS.ReadFile("web/offline/rules/support.json")
	if json.Unmarshal(data, &support) != nil || support[lang]["studyDanger"] == "" {
		http.Error(w, "unavailable", 503)
		return
	}
	_ = offlineTemplate.ExecuteTemplate(w, "screen.html", map[string]string{"Lang": lang, "Grant": grant, "State": string(stateJSON), "Cats": string(catJSON), "Help": support[lang]["studyDanger"]})
}

func (g lessonGrant) eligible(a core.Account) bool {
	return g.offline && g.sid == a.SID && g.token == a.Token && g.band == a.Band && !a.BlockAI && a.StudyEnabled && a.TutorEnabled
}

// Caller holds sessMu. Revoking an old grant must not cancel another
// child's reservation or leave a fresh parent launch waiting for expiry.
func (s *Server) releaseOffline(key string) {
	if key == s.offlineOwner {
		s.offlineOwner = ""
		s.offlineUntil = time.Time{}
	}
}

// Called with the settings lock after a successful save. Losing permission
// even briefly requires a new parent launch. Never extend an existing grant.
func (s *Server) revokeOffline(c core.Config) {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	for key, g := range s.lessons {
		if !g.offline {
			continue
		}
		i, ok := c.AccountByToken(g.token)
		if !ok || !g.eligible(c.Accounts[i]) || s.studyStatus(c, i, s.now()) == nil {
			s.releaseOffline(key)
			delete(s.lessons, key)
		}
	}
}

// Only this endpoint renews a filter snapshot. The grant is still bound
// to one child and the original expiry, and carries no parent privileges.
func (s *Server) currentOffline(w http.ResponseWriter, r *http.Request, key string, g lessonGrant) {
	if !g.offline || r.ContentLength != 0 {
		jsonErr(w, 403, "unavailable")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.Config()
	i, ok := c.AccountByToken(g.token)
	now := s.now()
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	current, exists := s.lessons[key]
	if !exists || !current.window.valid(now, current.expires) || !ok || !current.eligible(c.Accounts[i]) {
		s.releaseOffline(key)
		delete(s.lessons, key)
		jsonErr(w, 403, "unavailable")
		return
	}
	st := s.studyStatus(c, i, now)
	if st == nil {
		s.releaseOffline(key)
		delete(s.lessons, key)
		jsonErr(w, 403, "unavailable")
		return
	}
	cats := c.Accounts[i].Cats()
	if current.version != st.Version || !maps.Equal(current.cats, cats) {
		s.releaseOffline(key)
		current.version = st.Version
		current.cats = cats
		s.lessons[key] = current
	}
	writeJSON(w, 200, map[string]any{"version": st.Version, "cats": cats, "band": st.Band, "left": st.Left})
}

// One reservation per machine, even with multiple browser profiles. The client
// terminates its worker after 60 s. An abandoned page cannot occupy the slot
// indefinitely. No text, model output or file path crosses this endpoint.
func (s *Server) reserveOffline(w http.ResponseWriter, r *http.Request, key string, g lessonGrant) {
	if !g.offline || r.ContentLength != 0 {
		jsonErr(w, 403, "unavailable")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.Config()
	i, ok := c.AccountByToken(g.token)
	now := s.now()
	if !ok || c.SettingsVersion != g.version || !g.eligible(c.Accounts[i]) || !maps.Equal(g.cats, c.Accounts[i].Cats()) {
		jsonErr(w, 403, "unavailable")
		return
	}
	st := s.studyStatus(c, i, now)
	if st == nil {
		jsonErr(w, 403, "unavailable")
		return
	}
	if st.Left <= 0 {
		writeJSON(w, 200, studyAnswer{Flag: "limit"})
		return
	}
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	current, ok := s.lessons[key]
	if !ok || !current.window.valid(now, current.expires) {
		jsonErr(w, 403, "unavailable")
		return
	}
	if now.Before(s.offlineUntil) {
		jsonErr(w, 409, "busy")
		return
	}
	s.offlineOwner = key
	s.offlineUntil = now.Add(75 * time.Second)
	writeJSON(w, 200, map[string]any{"left": st.Left, "version": st.Version, "cats": g.cats})
}

func (s *Server) finishOffline(key string, flag bool, account *core.Account, version int) bool {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	g, ok := s.lessons[key]
	if !ok || !g.offline || !g.window.valid(s.now(), g.expires) {
		return false
	}
	valid := account == nil || (g.version == version && g.eligible(*account) && maps.Equal(g.cats, account.Cats()))
	if flag {
		return valid
	}
	if key != s.offlineOwner || !s.now().Before(s.offlineUntil) {
		return false
	}
	s.releaseOffline(key)
	return valid
}
