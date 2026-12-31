package api

import (
	"fmt"
	"net/http"
	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
	"strconv"
	"strings"
	"sync"
	"time"
)

// An access grant exists only in service memory. The service polls Windows
// even when every browser is closed. A browser cannot report activity.
type Console struct {
	SID   string
	ID    uint32
	Logon int64
	Epoch uint64 // counts locks, switches of users and sleep
	Last  time.Time
}

// Account names this sign-in to Windows: the person, the session, when it began
// and how often it was left since. ParentAccount names a browser's the same way.
func (c Console) Account() string {
	return fmt.Sprintf("%s/%d/%d/%d", c.SID, c.ID, c.Logon, c.Epoch)
}

type AccessGate struct {
	Read    func() (Console, bool)
	ReadNow func() (Console, bool) // never an answer from a moment ago; nil: Read gives none
	mu      sync.Mutex
	current Console
	token   string
	version int
	until   time.Time
	last    time.Time
	mode    string
	video   string
}
type AccessView struct {
	Mode       string `json:"mode"`
	Idle       int    `json:"idle"`
	Seconds    int    `json:"seconds"`
	Supervised bool   `json:"supervised,omitempty"`
	video      string
}

func idleMinutes(a core.Account) int {
	if a.ReturnMinutes >= 1 && a.ReturnMinutes <= 30 {
		return a.ReturnMinutes
	}
	return 10
}
func consoleAllowed(user Console, acct core.Account) bool {
	return user.SID != "" && (acct.SID == core.AllSID || strings.EqualFold(user.SID, acct.SID))
}

// fresh reads the console for a decision that an answer from a moment ago
// would spoil: a person who just came back would count as away.
func (g *AccessGate) fresh() (Console, bool) {
	if g.ReadNow != nil {
		return g.ReadNow()
	}
	return g.Read()
}

// A mode other than Child starts only for the browser that asks: from is its
// Account. Over remote desktop it would open the computer for whoever sits there.
// Consume a request only after the console and schedule checks succeed.
// Keep a supervised video inside this grant so no pass survives a handoff.
func (g *AccessGate) grant(c core.Config, i int, mode string, now time.Time, from, video string, consume func() bool) bool {
	if g == nil || g.Read == nil || c.SetupPending {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	a := c.Accounts[i]
	if mode == "child" {
		if g.token == a.Token {
			g.mode = ""
		}
		return true
	}
	if mode != "parent" && mode != "together" {
		return false
	}
	active, ok := g.fresh()
	now = notBefore(now, active.Last)
	if !ok || from != active.Account() || !consoleAllowed(active, a) || active.Last.IsZero() || active.Last.After(now) || now.Sub(active.Last) >= time.Duration(idleMinutes(a))*time.Minute {
		return false
	}
	if mode == "together" {
		if paused, _ := a.PausedAt(now); paused || a.BedtimeActiveAt(now) || a.HomeworkActive(now) {
			return false
		}
	}
	duration := time.Hour
	if video != "" {
		if mode != "together" || !videoIDPattern.MatchString(video) || consume == nil || !consume() {
			return false
		}
		duration = min(videoDuration, store.FinishCutoff(a, now).Sub(now))
	}
	g.current, g.token, g.mode, g.version, g.video = active, a.Token, mode, c.SettingsVersion, video
	g.last, g.until = now, now.Add(duration)
	return true
}
func (g *AccessGate) View(c core.Config, a core.Account, now time.Time) *AccessView {
	if g == nil || g.Read == nil {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	v := &AccessView{Mode: "child", Idle: idleMinutes(a)}
	if g.mode == "" || a.Token != g.token {
		return v
	}
	now = notBefore(now, g.last)
	deadline := g.current.Last.Add(time.Duration(v.Idle) * time.Minute)
	user, ok := g.Read()
	if ok && !now.Before(deadline) && !user.Last.After(g.current.Last) {
		user, ok = g.fresh()
	}
	now = notBefore(now, user.Last)
	if !ok || c.SetupPending || g.version != c.SettingsVersion || !consoleAllowed(user, a) || user.ID != g.current.ID ||
		user.Logon != g.current.Logon || user.SID != g.current.SID || user.Epoch != g.current.Epoch || user.Last.IsZero() || now.Before(g.last) || !now.Before(g.until) ||
		user.Last.After(now) || now.Sub(g.last) > 20*time.Second {
		g.mode = ""
		return v
	}
	if g.mode == "together" {
		if p, _ := a.PausedAt(now); p || a.BedtimeActiveAt(now) || a.HomeworkActive(now) {
			g.mode = ""
			return v
		}
	}
	// Late input cannot extend a grant that already timed out between polls.
	if user.Last.Before(g.current.Last) || !deadline.After(user.Last) || !now.Before(deadline) && !user.Last.After(g.current.Last) {
		g.mode = ""
		return v
	}
	if user.Last.After(g.current.Last) {
		g.current.Last = user.Last
	}
	g.last = now
	v.Seconds = int(min(g.until.Sub(now), g.current.Last.Add(time.Duration(v.Idle)*time.Minute).Sub(now)) / time.Second)
	if v.Seconds <= 0 {
		g.mode = ""
		v.Seconds = 0
		return v
	}
	v.Mode = g.mode
	v.Supervised, v.video = g.video != "", g.video
	return v
}
func (g *AccessGate) Poll(c core.Config, now time.Time) {
	if g == nil {
		return
	}
	for _, a := range c.Accounts {
		g.View(c, a, now)
	}
}
func (s *Server) handleAccess(w http.ResponseWriter, r *http.Request, lang string, ss *session, token string) {
	c := s.Config()
	i := formAccount(r, c)
	mode := r.PostForm.Get("mode")
	minutes, err := strconv.Atoi(r.PostForm.Get("idle"))
	if i < 0 || s.Access == nil || err != nil || !containsStr([]string{"child", "parent", "together"}, mode) || minutes < 1 || minutes > 30 || strconv.Itoa(minutes) != r.PostForm.Get("idle") {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	a := c.Accounts[i]
	if idleMinutes(a) != minutes {
		err = s.updateForm(r, func(next *core.Config) error {
			j, ok := next.AccountByToken(a.Token)
			if !ok {
				return http.ErrNoCookie
			}
			next.Accounts[j].ReturnMinutes = minutes
			return nil
		})
		c = s.Config()
		j, ok := c.AccountByToken(a.Token)
		if err != nil || !ok {
			s.redirect(w, r, lang, "err", "bad_input")
			return
		}
		i = j
	}
	s.handoff(w, r, lang, ss, token, c, i, mode, "", nil)
}

func (s *Server) handoff(w http.ResponseWriter, r *http.Request, lang string, ss *session, token string, c core.Config, i int, mode, video string, consume func() bool) {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	now := s.now()
	if ss == nil || s.sessions[token] != ss || !ss.window.valid(now, ss.exp) || !s.Access.grant(c, i, mode, now, ss.account, video, consume) {
		s.redirect(w, r, lang, "err", "accessError")
		return
	}
	// Other browsers on this PC can still have a signed-in parent panel.
	clear(s.sessions)
	clear(s.lessons)
	setCookie(w, sessionCookie, "", -1)
	s.redirect(w, r, lang, "ok", "access_"+mode)
}
func (s *Server) handleChild(w http.ResponseWriter, r *http.Request, c core.Config, i int) {
	s.sessMu.Lock()
	s.Access.grant(c, i, "child", s.now(), "", "", nil)
	clear(s.sessions)
	s.sessMu.Unlock()
	writeJSON(w, 200, s.state(c, i))
}
