package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"raisesteady-guard/agent/internal/core"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// studyWait is the longest an online question may take: the permission check and the lesson together. It ends
// before the desktop's own web server (HTTPServer, 15 s) and the child's browser (18.5 s) give up, so the child
// always gets a hint.
const studyWait = 14 * time.Second

// studyRest follows trouble on the way: no connection, a service that is not ready, an answer this Guard does not
// understand. For two minutes Guard then sends no question, and children get a hint from this computer at once. A
// refusal is no trouble: the next question asks for permission again, with the computer code and pass alone.
type studyRest struct {
	mu    sync.Mutex
	until time.Time
	pass  [32]byte // the pass it was about: a new pass starts afresh
}

const studyRestFor = 2 * time.Minute

func (r *studyRest) start(pass string, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.until, r.pass = now.Add(studyRestFor), sha256.Sum256([]byte(pass))
}

func (r *studyRest) end() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.until = time.Time{}
}

// on is false when the clock was set back: a rest never lasts longer than two minutes.
func (r *studyRest) on(pass string, now time.Time) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	left := r.until.Sub(now)
	return left > 0 && left <= studyRestFor && r.pass == sha256.Sum256([]byte(pass))
}

type studyStatus struct {
	Cats    map[string]bool `json:"cats"`
	Band    string          `json:"band"`
	Online  bool            `json:"online"`
	Left    int             `json:"left"`
	Limit   int             `json:"limit"`
	Version int             `json:"version"`
}

func canStudy(band string) bool { return band == "6-8" || band == "9-12" || teen(band) }
func teen(band string) bool     { return band == "13-15" || band == "16-17" }
func remoteConfigured() bool {
	u, err := url.Parse(TutorAccountURL)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Path == "/guard-ai/" && u.RawQuery == "" && u.Fragment == "" && TutorKey != "off" && TutorKey != "preview" && TutorKey != "local"
}
func studyLimit(c core.Config, i int, now time.Time) int {
	if _, ok := passExpiry(c, now); ok && remoteConfigured() {
		if strings.HasPrefix(c.TutorPass, "T.") {
			return 10
		}
		return 30
	}
	start := c.Accounts[i].StudyStarted
	if start == 0 || (now.Unix() >= start && now.Unix()-start < 30*86400) {
		return 10
	}
	return 3
}

func (s *Server) studyStatus(c core.Config, i int, now time.Time) *studyStatus {
	a := c.Accounts[i]
	if session := s.Access.View(c, a, now); session != nil && session.Mode == "parent" {
		return nil
	}
	if c.SetupPending || TutorKey == "off" || !a.TutorEnabled || !a.StudyEnabled || !canStudy(a.Band) || a.BedtimeActiveAt(now) {
		return nil
	}
	if p, _ := a.PausedAt(now); p {
		return nil
	}
	day := s.Store.Today(a.SID)
	browse, _ := a.LimitsOn(now)
	if day.BrowseSec >= (browse+day.ExtraMin)*60 {
		return nil
	}
	lim := studyLimit(c, i, now)
	used, _ := s.Store.StudyReport(a.SID)
	_, ok := passExpiry(c, now)
	return &studyStatus{Cats: a.Cats(), Band: a.Band, Online: ok && a.StudyOnline && teen(a.Band) && remoteConfigured(), Left: max(0, lim-used), Limit: lim, Version: c.SettingsVersion}
}

type studyTurn struct {
	Subject  string `json:"subject"`
	Flag     string `json:"flag"`
	Lang     string `json:"lang"`
	Text     string `json:"text,omitempty"`
	Previous string `json:"previous,omitempty"`
	Version  int    `json:"version"`
}
type studyAnswer struct {
	Question string `json:"question,omitempty"`
	Flag     string `json:"flag,omitempty"`
	Left     int    `json:"left"`
}

var studyFlags = []string{"danger", "fear", "adult", "private", "shortcut", "unsafe", "boundary"}
var studySubjects = []string{"math", "science", "writing", "reading", "history", "geography"}

func (s *Server) handleStudy(w http.ResponseWriter, r *http.Request, _ core.Config, _ int) {
	s.studyTurnRequest(w, r, false)
}

func (s *Server) studyTurnRequest(w http.ResponseWriter, r *http.Request, offline bool) {
	var q studyTurn
	dec := json.NewDecoder(io.LimitReader(r.Body, 4097))
	dec.DisallowUnknownFields()
	if r.ContentLength < 0 || r.ContentLength > 4096 || dec.Decode(&q) != nil || dec.Decode(&struct{}{}) != io.EOF ||
		!containsStr([]string{"en", "ka", "ru"}, q.Lang) || !containsStr(studySubjects, q.Subject) ||
		(q.Flag != "" && !containsStr(studyFlags, q.Flag)) || utf8.RuneCountInString(q.Text) > 320 || utf8.RuneCountInString(q.Previous) > 240 {
		jsonErr(w, 400, "invalid")
		return
	}
	if offline {
		// Even a profile that also has Family online consent never sends
		// free text through this lesson. Count only completed answers.
		if q.Text != "" || q.Previous != "" || (q.Subject != "science" && q.Subject != "math") {
			jsonErr(w, 403, "unavailable")
			return
		}
	}
	token := r.Header.Get("X-KG-Token")
	s.mu.Lock()
	c := s.Config()
	i, ok := c.AccountByToken(token)
	if !ok {
		s.mu.Unlock()
		jsonErr(w, 403, "unavailable")
		return
	}
	if offline && !s.finishOffline(r.Header.Get("X-Study-Session"), q.Flag != "", &c.Accounts[i], q.Version) {
		s.mu.Unlock()
		jsonErr(w, 403, "unavailable")
		return
	}
	state := s.studyStatus(c, i, s.now())
	if state == nil || state.Version != q.Version || (q.Text != "" || q.Previous != "") && (!state.Online || q.Flag != "") {
		s.mu.Unlock()
		jsonErr(w, 403, "unavailable")
		return
	}
	if q.Flag == "" && shortcutRequest.MatchString(q.Text) {
		q.Flag = "shortcut"
		q.Text = ""
		q.Previous = ""
	}
	subject := q.Subject
	if q.Flag != "" {
		subject = ""
	}
	sid := c.Accounts[i].SID
	left, allowed := s.Store.StudyTurn(sid, subject, q.Flag, state.Limit)
	s.mu.Unlock()
	if !allowed {
		writeJSON(w, 200, studyAnswer{Flag: "limit"})
		return
	}
	result := studyAnswer{Left: left, Flag: q.Flag}
	if q.Text != "" {
		reply := s.askOnline(r.Context(), token, sid, c, q)
		// No remote response after revocation or a change of account.
		s.mu.Lock()
		defer s.mu.Unlock()
		current := s.Config()
		j, exists := current.AccountByToken(token)
		if !exists || current.Accounts[j].SID != sid {
			jsonErr(w, 403, "unavailable")
			return
		}
		fresh := s.studyStatus(current, j, s.now())
		if fresh == nil || !fresh.Online || fresh.Version != state.Version {
			jsonErr(w, 403, "unavailable")
			return
		}
		if reply.Flag != "" {
			s.Store.StudyTurn(sid, "", reply.Flag, state.Limit)
			result.Flag = reply.Flag
		} else {
			result.Question = reply.Question
		}
	}
	writeJSON(w, 200, result)
}

// askOnline replaces the typed question with a local topic label before any
// network request. An empty answer lets the child use a hint on this computer.
func (s *Server) askOnline(ctx context.Context, token, sid string, c core.Config, q studyTurn) studyAnswer {
	if !s.hints.begin(token, &q, s.now()) {
		return studyAnswer{}
	}
	var verified string
	defer func() { s.hints.end(token, verified) }()
	if s.rest.on(c.TutorPass, s.now()) {
		return studyAnswer{}
	}
	within, cancel := context.WithTimeout(ctx, studyWait)
	defer cancel()
	trouble := func() studyAnswer {
		if ctx.Err() == nil { // the child closing the page is not trouble
			s.rest.start(c.TutorPass, s.now())
		}
		return studyAnswer{}
	}
	// Ask about the credential alone, with the same request as "Ask RaiseSteady now" (ready.go). A disconnected
	// computer must not send the next question to find out that access was revoked.
	switch permissionStatus(within, c) {
	case http.StatusNoContent:
	case http.StatusForbidden:
		return studyAnswer{}
	default:
		return trouble()
	}
	// Approval can change while the server checks the subscription.
	current := s.Config()
	i, found := current.AccountByToken(token)
	if !found || current.Accounts[i].SID != sid || current.SettingsVersion != c.SettingsVersion || current.TutorPass != c.TutorPass {
		return studyAnswer{}
	}
	fresh := s.studyStatus(current, i, s.now())
	if fresh == nil || !fresh.Online {
		return studyAnswer{}
	}
	reply, status := studyRequest(within, current, fresh.Band, q)
	verified = reply.Question
	switch status {
	case http.StatusOK:
		s.rest.end()
		return reply
	case http.StatusTooManyRequests: // another computer took today's last shared question, or two hints are being chosen
		return studyAnswer{}
	}
	return trouble()
}

// Device credentials never enter the browser. No retries or redirects. The status is 200 only with an answer that
// Guard can use, and 0 when none came or Guard cannot read it.
func studyRequest(ctx context.Context, c core.Config, band string, q studyTurn) (studyAnswer, int) {
	payload, _ := json.Marshal(map[string]string{"code": deviceCode(c.InstallID), "pass": c.TutorPass,
		"band": band, "subject": q.Subject, "lang": q.Lang, "text": q.Text, "previous": q.Previous})
	req, err := http.NewRequestWithContext(ctx, "POST", TutorAccountURL+"lesson", bytes.NewReader(payload))
	if err != nil {
		return studyAnswer{}, 0
	}
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Timeout: studyWait, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return studyAnswer{}, 0
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return studyAnswer{}, res.StatusCode
	}
	var result studyAnswer
	body, err := io.ReadAll(io.LimitReader(res.Body, 2049))
	if err != nil || len(body) > 2048 {
		return studyAnswer{}, 0
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&result) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return studyAnswer{}, 0
	}
	if containsStr(studyFlags, result.Flag) && result.Question == "" || result.Flag == "" && validQuestion(result.Question, q.Subject) {
		return result, http.StatusOK
	}
	return studyAnswer{}, 0
}
