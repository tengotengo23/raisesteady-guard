package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"raisesteady-guard/agent/internal/core"
	"strings"
)

// Compare only the fields this section can replace. Never expose the
// underlying credentials. Restarting the service also ends form sessions.
var formKey = []byte(core.NewToken())

type formState struct {
	ID   string
	Seen map[string]string
}

var sections = map[string]string{"save": "limits", "defaults": "limits", "apps": "apps", "pause": "pause", "access": "now", "tutor": "tutor", "request": "requests", "words": "words", "news": "news", "pin": "pin", "accounts": "accounts", "setup": "setup", "recheck": "browsers", "lesson": "tutor", "tutor-check": "ready"}

func fingerprint(c core.Config, i int, sec string) string {
	var v any
	var a core.Account
	if i >= 0 && i < len(c.Accounts) {
		a = c.Accounts[i]
	}
	switch sec {
	case "setup":
		v = c
	case "accounts":
		ids := []string{c.Mode}
		for _, x := range c.Accounts {
			ids = append(ids, x.SID, x.Token)
		}
		v = ids
	case "pin":
		v = c.Pin
	case "news":
		v = []any{c.News, c.NewsHidden}
	case "limits":
		v = []any{a.Band, a.BrowseMin, a.VideoMin, a.Bedtime, a.Weekend, a.Homework, a.Allow, a.Block, a.FocusMode, a.VideoVoiceOff, a.Adblock, a.FamilyDNSOff, a.ShowPlayback, a.FinishSelf, a.BlockAI, a.ScreenedOnly, a.BibleAllowed, a.SearchesOff, a.TopicsOff, a.CatsOff, a.OptIn, c.UTCOffsetMin}
	case "apps":
		v = []any{a.GameMin, a.Apps, a.Band}
	case "pause":
		v = []any{a.PauseUntil, a.PauseRevision}
	case "tutor":
		v = []any{a.TutorEnabled, a.StudyEnabled, a.StudyOnline, a.LessonsErased, a.Band, c.TutorPass}
	case "now":
		v = a.ReturnMinutes
	case "requests":
		v = []any{a.Allow, a.Block, a.PauseUntil, a.Band}
	}
	h := hmac.New(sha256.New, formKey)
	_ = json.NewEncoder(h).Encode([]any{sec, a.SID, a.Token, v})
	return hex.EncodeToString(h.Sum(nil))
}
func formStates(c core.Config) []formState {
	out := make([]formState, len(c.Accounts))
	for i, a := range c.Accounts {
		m := map[string]string{}
		for _, sec := range sections {
			if sec != "setup" {
				m[sec] = fingerprint(c, i, sec)
			}
		}
		out[i] = formState{a.SID, m}
	}
	return out
}
func sectionOf(r *http.Request) string { return sections[strings.TrimPrefix(r.URL.Path, "/parent/")] }
func validForm(r *http.Request, c core.Config) bool {
	sec := sectionOf(r)
	if sec == "" {
		return true
	}
	i := formAccount(r, c)
	if r.PostForm.Has("accountID") && i < 0 {
		return false
	}
	if sec == "setup" {
		i = -1
	}
	want := fingerprint(c, i, sec)
	if !r.PostForm.Has("snapshot") {
		// Pre-upgrade clients lack a comparison value. Bind their request to
		// the first read and preserve fields they could never have displayed.
		r.PostForm.Set("snapshot", want)
		return true
	}
	return core.ConstantTimeEqual(want, r.PostForm.Get("snapshot"))
}
func (s *Server) updateForm(r *http.Request, fn func(*core.Config) error) error {
	err := s.update(func(c *core.Config) error {
		if !validForm(r, *c) {
			r.PostForm.Set("_changed", "1")
			return errors.New("stale form")
		}
		return fn(c)
	})
	if errors.Is(err, errNotSaved) {
		r.PostForm.Set("_unsaved", "1")
	}
	return err
}

// errNotSaved: nothing was wrong with the form, the disk refused it.
var errNotSaved = errors.New("the settings could not be saved")
