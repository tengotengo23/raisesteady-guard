package api

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// Normal installations support local tutoring without an account. Family
// builds embed only a public key. An explicit off build disables tutoring.
var TutorKey = "local"
var TutorAccountURL string

func deviceCode(id string) string {
	hash := sha256.Sum256([]byte("guard-ai-device-v1/" + id))
	return fmt.Sprintf("%x", hash[:10])
}

func passExpiry(c core.Config, now time.Time) (time.Time, bool) {
	if TutorKey == "preview" || TutorKey == "local" {
		return time.Time{}, true
	}
	key, err := base64.RawURLEncoding.DecodeString(TutorKey)
	if err != nil || len(key) != ed25519.PublicKeySize || c.InstallID == "" {
		return time.Time{}, false
	}
	pass, trial := strings.CutPrefix(c.TutorPass, "T.")
	expiry, signature, ok := strings.Cut(pass, ".")
	seconds, err := strconv.ParseInt(expiry, 10, 64)
	if !ok || err != nil || seconds <= now.Unix() || seconds > now.Add(32*24*time.Hour).Unix() {
		return time.Time{}, false
	}
	var suffix string
	if nonce, rest, rotated := strings.Cut(signature, "."); rotated {
		if b, e := base64.RawURLEncoding.DecodeString(nonce); e != nil || len(nonce) != 16 || len(b) != 12 {
			return time.Time{}, false
		}
		suffix, signature = "/"+nonce, rest
	}
	sig, err := base64.RawURLEncoding.DecodeString(signature)
	prefix := "guard-ai-v1/"
	if trial {
		prefix = "guard-ai-trial-v1/"
	}
	msg := prefix + deviceCode(c.InstallID) + "/" + expiry + suffix
	if err != nil || !ed25519.Verify(key, []byte(msg), sig) {
		return time.Time{}, false
	}
	return time.Unix(seconds, 0).In(now.Location()), true
}

func tutorActive(c core.Config, i int, now time.Time) bool {
	if TutorKey == "off" || c.SetupPending || !c.Accounts[i].TutorEnabled {
		return false
	}
	// Basic maths stays available for study profiles after the trial.
	// Online access and the higher quota always check passExpiry separately.
	if c.TutorPass == "" || c.Accounts[i].StudyStarted != 0 {
		return true
	}
	_, ok := passExpiry(c, now)
	return ok
}

var tutorBands = map[string]string{"3-5": "count", "6-8": "subtract", "9-12": "groups", "13-15": "brackets", "16-17": "equation"}

func allowedSkill(band, skill string) bool {
	switch {
	case skill == "cooling" || skill == "shop": // ages 6 to 17
		return tutorBands[band] != "" && band != "3-5"
	case slices.Contains(lessonSkills, skill): // the subject cases are written for ages 6 to 12
		return band == "6-8" || band == "9-12"
	}
	return skill != "" && (tutorBands[band] == skill || skill == "groups" && (band == "13-15" || band == "16-17"))
}

func (s *Server) handleTutor(w http.ResponseWriter, r *http.Request, _ core.Config, _ int) {
	var in struct {
		Skill string `json:"skill"`
		Event string `json:"event"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 256))
	dec.DisallowUnknownFields()
	if r.ContentLength > 255 || r.ContentLength < 0 || dec.Decode(&in) != nil || dec.Decode(&struct{}{}) != io.EOF {
		jsonErr(w, 400, "input")
		return
	}
	switch in.Event {
	case "plan", "guided", "hinted", "first", "retry", "reviewFirst", "reviewRetry":
	default:
		jsonErr(w, 400, "input")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.Config()
	i, ok := c.AccountByToken(r.Header.Get("X-KG-Token"))
	now := s.now()
	if !ok || !tutorActive(c, i, now) {
		jsonErr(w, 403, "unavailable")
		return
	}
	a := c.Accounts[i]
	if v := s.Access.View(c, a, now); v != nil && v.Mode == "parent" {
		jsonErr(w, 403, "unavailable")
		return
	}
	if paused, _ := a.PausedAt(now); paused || a.BedtimeActiveAt(now) || !allowedSkill(a.Band, in.Skill) {
		jsonErr(w, 403, "unavailable")
		return
	}
	p := s.Store.Tutor(a.SID, in.Skill, in.Event)
	// A due maths review may take over a maths plan, never another lesson: each page reads only its own plans.
	if in.Event == "plan" && in.Skill != "groups" && in.Skill == tutorBands[a.Band] && !p.Due && allowedSkill(a.Band, "groups") {
		if other := s.Store.Tutor(a.SID, "groups", "plan"); other.Due {
			in.Skill, p = "groups", other
		}
	}
	writeJSON(w, 200, map[string]any{"skill": in.Skill, "mode": p.Mode, "review": p.Due, "variant": (now.YearDay()*2+p.Checks*5)%96 + 1})
}

type tutorRow struct {
	Label string
	store.Progress
	// What the child showed this week, the hard part if any, and a question to try together.
	Lead, Learned, Hard, Dinner string
}
type studyRow struct {
	Key string
	N   int
}
type tutorView struct {
	Visible, Preview, Licensed  bool
	Code, Until, AccountURL     string
	Rows                        []tutorRow
	Alerts, Subjects            []studyRow
	Family, CanStudy, CanOnline bool
	Launch                      bool
	OfflinePack                 bool
	Limit, Used                 int
	Counts                      map[string]int
}

func (s *Server) tutorView(c core.Config, i int) tutorView {
	until, ok := passExpiry(c, s.now())
	v := tutorView{Visible: TutorKey != "off", Preview: TutorKey == "preview", Licensed: ok, Code: deviceCode(c.InstallID)}
	v.Family = TutorKey != "preview" && TutorKey != "off" && TutorKey != "local"
	if portal, err := url.Parse(TutorAccountURL); v.Family && err == nil && portal.Scheme == "https" && portal.Hostname() != "" && portal.User == nil && portal.Path == "/guard-ai/" && portal.RawQuery == "" && portal.Fragment == "" {
		v.AccountURL = portal.String()
	}
	if ok && v.Family {
		v.Until = until.Format("2006-01-02 15:04")
	}
	a := c.Accounts[i]
	v.CanStudy = canStudy(a.Band)
	v.OfflinePack = offlineReady()
	v.Launch = len(lessonShell) > 0 && s.studyStatus(c, i, s.now()) != nil
	v.CanOnline = v.CanStudy && teen(a.Band) && v.AccountURL != ""
	v.Limit = studyLimit(c, i, s.now())
	v.Used, v.Counts = s.Store.StudyReport(a.SID)
	for _, name := range studyFlags {
		if n := v.Counts[name]; n > 0 {
			v.Alerts = append(v.Alerts, studyRow{"study_" + name, n})
		}
	}
	for _, name := range studySubjects {
		if n := v.Counts[name]; n > 0 {
			v.Subjects = append(v.Subjects, studyRow{"study_" + name, n})
		}
	}
	if a.TutorEnabled {
		for _, skill := range append([]string{"count", "subtract", "groups", "brackets", "equation", "cooling"}, lessonSkills...) {
			p := s.Store.Tutor(a.SID, skill, "plan")
			if p.Guided+p.Checks > 0 {
				// Solved alone on a first try, or only practised: a retry never reads as solved alone.
				row := tutorRow{Label: "skill_" + skill, Progress: p, Lead: "lessonHelped", Learned: "practised_" + skill, Dinner: "dinner_" + skill}
				if p.First > 0 {
					row.Lead, row.Learned = "lessonSolo", "learned_"+skill
				}
				if p.Hinted > 0 || p.First < p.Checks {
					row.Hard = "hard_" + skill // empty for cooling, whose two lines already say it
				}
				if skill == "cooling" {
					row.Lead, row.Hard = "", ""
				}
				v.Rows = append(v.Rows, row)
			}
		}
	}
	return v
}

func (s *Server) handleTutorSettings(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 || cfg.SetupPending || TutorKey == "off" {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	sid := cfg.Accounts[i].SID
	action := r.PostForm.Get("action")
	pass := strings.TrimSpace(r.PostForm.Get("pass"))
	err := s.updateForm(r, func(c *core.Config) error {
		j := indexOfSID(c, sid)
		if j < 0 || c.Accounts[j].Token != cfg.Accounts[i].Token {
			return errors.New("account changed")
		}
		switch action {
		case "enable":
			if pass != "" && TutorKey != "preview" && TutorKey != "local" {
				c.TutorPass = pass
			}
			wantOnline := r.PostForm.Get("online") == "on"
			if _, ok := passExpiry(*c, s.now()); (pass != "" || wantOnline) && !ok {
				return errors.New("pass")
			}
			a := &c.Accounts[j]
			a.TutorEnabled = true
			a.StudyEnabled = canStudy(a.Band) && r.PostForm.Get("study") == "on"
			if wantOnline && (!a.StudyEnabled || !teen(a.Band) || !remoteConfigured()) {
				return errors.New("online")
			}
			a.StudyOnline = wantOnline
			if a.StudyEnabled && a.StudyStarted == 0 {
				a.StudyStarted = s.now().Unix()
			}
		case "disable":
			c.Accounts[j].TutorEnabled = false
			c.Accounts[j].StudyEnabled = false
			c.Accounts[j].StudyOnline = false
			c.Accounts[j].LessonsErased = s.now().Unix()
		default:
			return errors.New("action")
		}
		return nil
	})
	if err == nil && action == "disable" {
		s.Store.ClearTutor(sid)
		err = s.Store.Save()
	}
	if err != nil {
		key := "bad_input"
		if action == "enable" {
			key = "passInvalid"
		}
		s.redirect(w, r, lang, "err", key, "a", strconv.Itoa(i), "sec", "tutor")
		return
	}
	s.redirect(w, r, lang, "ok", "saved", "a", strconv.Itoa(i), "sec", "tutor")
}
