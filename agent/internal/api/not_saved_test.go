package api

import (
	"errors"
	"net/url"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/core"
)

const here = "http://127.0.0.1:47615"

// A parent whose disk is full typed nothing wrong. "Please check the values"
// would send them looking for a mistake that is not there.
func TestFailedSaveIsNotCalledAWrongValue(t *testing.T) {
	r := newRig(t)
	b := newBrowser(t, r)
	b.login("2468")
	good := func() url.Values {
		return url.Values{"csrf": {b.csrf()}, "a": {"0"}, "band": {"9-12"}, "browseMin": {"100"}, "videoMin": {"50"}, "bedStart": {"21:00"}, "bedEnd": {"07:00"}, "allow": {"school.example"}, "block": {""}, "focusMode": {"on"}}
	}
	before := r.cfg.Clone()
	save := r.s.Save
	r.s.Save = func(core.Config) error { return errors.New("write config.json: no space left on device") }
	for _, c := range []struct {
		path string
		form url.Values
	}{
		{"/parent/save", good()},
		{"/parent/pin", url.Values{"csrf": {b.csrf()}, "pinNow": {"2468"}, "pinNew": {"97531"}, "pinAgain": {"97531"}}},
	} {
		to := b.send("POST", c.path, c.form, here).Header().Get("Location")
		if !strings.Contains(to, "err=not_saved") {
			t.Errorf("%s: %s", c.path, to)
		}
		for lang, want := range map[string]string{"en": "Is the disk full?", "ka": "დისკი", "ru": "диск"} {
			if page := b.send("GET", "/parent?lang="+lang+"&err=not_saved&sec=pin", nil, "").Body.String(); !strings.Contains(page, want) {
				t.Errorf("the %s page does not say why", lang)
			}
		}
	}
	if !r.cfg.Pin.Check("2468") || r.cfg.SettingsVersion != before.SettingsVersion {
		t.Error("something changed")
	}
	// A value that is wrong is still called wrong, and with room it saves.
	r.s.Save = save
	bad := good()
	bad.Set("browseMin", "1")
	bad.Set("_unsaved", "1") // The browser cannot assert a disk failure.
	if to := b.send("POST", "/parent/save", bad, here).Header().Get("Location"); !strings.Contains(to, "err=bad_input") {
		t.Errorf("a wrong value: %s", to)
	}
	if to := b.send("POST", "/parent/save", good(), here).Header().Get("Location"); !strings.Contains(to, "ok=saved") {
		t.Errorf("with room again: %s", to)
	}
}

func TestFailedFirstSetupIsNotCalledAWrongValue(t *testing.T) {
	r := waitingRig(t)
	b := newBrowser(t, r)
	b.send("GET", "/parent", nil, "")
	r.s.Save = func(core.Config) error { return errors.New("no space left on device") }
	to := b.send("POST", "/parent/setup", setupForm(b), here).Header().Get("Location")
	if !strings.Contains(to, "err=not_saved") {
		t.Errorf("first setup: %s", to)
	}
	if page := b.send("GET", to, nil, "").Body.String(); !strings.Contains(page, "Is the disk full?") || !r.cfg.SetupPending {
		t.Error("the setup page does not say why, or the setup counts as done")
	}
}
