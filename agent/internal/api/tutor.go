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
	"strconv"
	"strings"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// The test build is explicitly labelled "preview". A paid build contains
// only the public verification key. No device makes an entitlement request.
var TutorKey = "off"
var TutorAccountURL string

func deviceCode(id string) string {
	hash := sha256.Sum256([]byte("guard-ai-device-v1/" + id))
	return fmt.Sprintf("%x", hash[:10])
}

func passExpiry(c core.Config, now time.Time) (time.Time, bool) {
	if TutorKey == "preview" {
		return time.Time{}, true
	}
	key, err := base64.RawURLEncoding.DecodeString(TutorKey)
	if err != nil || len(key) != ed25519.PublicKeySize || c.InstallID == "" {
		return time.Time{}, false
	}
	expiry, signature, ok := strings.Cut(c.TutorPass, ".")
	seconds, err := strconv.ParseInt(expiry, 10, 64)
	if !ok || err != nil || seconds <= now.Unix() || seconds > now.Add(32*24*time.Hour).Unix() {
		return time.Time{}, false
	}
	sig, err := base64.RawURLEncoding.DecodeString(signature)
	msg := "guard-ai-v1/" + deviceCode(c.InstallID) + "/" + expiry
	if err != nil || !ed25519.Verify(key, []byte(msg), sig) {
		return time.Time{}, false
	}
	return time.Unix(seconds, 0).In(now.Location()), true
}

func tutorActive(c core.Config, i int, now time.Time) bool {
	if c.SetupPending || !c.Accounts[i].TutorEnabled {
		return false
	}
	_, ok := passExpiry(c, now)
	return ok
}

var tutorBands = map[string]string{"3-5": "count", "6-8": "subtract", "9-12": "groups", "13-15": "brackets", "16-17": "equation"}

func allowedSkill(band, skill string) bool {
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
	if paused, _ := a.PausedAt(now); paused || a.BedtimeActiveAt(now) || !allowedSkill(a.Band, in.Skill) {
		jsonErr(w, 403, "unavailable")
		return
	}
	p := s.Store.Tutor(a.SID, in.Skill, in.Event)
	if in.Event == "plan" && in.Skill != "groups" && !p.Due && allowedSkill(a.Band, "groups") {
		if other := s.Store.Tutor(a.SID, "groups", "plan"); other.Due {
			in.Skill, p = "groups", other
		}
	}
	writeJSON(w, 200, map[string]any{"skill": in.Skill, "mode": p.Mode, "review": p.Due, "variant": (now.YearDay()*2+p.Checks*5)%96 + 1})
}

type tutorRow struct {
	Label string
	store.Progress
}
type tutorView struct {
	Visible, Preview, Licensed bool
	Code, Until, AccountURL    string
	Rows                       []tutorRow
}

func (s *Server) tutorView(c core.Config, i int) tutorView {
	until, ok := passExpiry(c, s.now())
	v := tutorView{Visible: TutorKey != "off", Preview: TutorKey == "preview", Licensed: ok, Code: deviceCode(c.InstallID)}
	if portal, err := url.Parse(TutorAccountURL); !v.Preview && err == nil && portal.Scheme == "https" && portal.Hostname() != "" && portal.User == nil && portal.Path == "/guard-ai/" && portal.RawQuery == "" && portal.Fragment == "" {
		v.AccountURL = portal.String()
	}
	if ok && !v.Preview {
		v.Until = until.Format("2006-01-02 15:04")
	}
	a := c.Accounts[i]
	if a.TutorEnabled {
		for _, skill := range []string{"count", "subtract", "groups", "brackets", "equation"} {
			p := s.Store.Tutor(a.SID, skill, "plan")
			if p.Guided+p.Checks > 0 {
				v.Rows = append(v.Rows, tutorRow{"skill_" + skill, p})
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
	err := s.update(func(c *core.Config) error {
		j := indexOfSID(c, sid)
		if j < 0 || c.Accounts[j].Token != cfg.Accounts[i].Token {
			return errors.New("account changed")
		}
		switch action {
		case "enable":
			if pass != "" && TutorKey != "preview" {
				c.TutorPass = pass
			}
			if _, ok := passExpiry(*c, s.now()); !ok {
				return errors.New("pass")
			}
			c.Accounts[j].TutorEnabled = true
		case "disable":
			c.Accounts[j].TutorEnabled = false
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
