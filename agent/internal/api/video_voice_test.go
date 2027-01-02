package api

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestVideoVoiceParentControl(t *testing.T) {
	r := newRig(t)
	read := func() bool { return decodeState(t, r.do(req{path: "/v1/state", token: tokA})).VideoVoiceOff }
	if read() {
		t.Fatal("local voice should be available initially")
	}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	for _, lang := range []string{"en", "ka", "ru"} {
		page := b.send("GET", "/parent?lang="+lang, nil, "").Body.String()
		if !strings.Contains(page, `name="videoVoice" checked`) || !strings.Contains(page, `name="videoVoiceSetting" value="1"`) {
			t.Fatalf("parent switch absent in %s", lang)
		}
	}
	f := url.Values{"a": {"0"}, "band": {"6-8"}, "browseMin": {"90"}, "videoMin": {"45"}, "bedStart": {"20:00"}, "bedEnd": {"07:00"}, "focusMode": {"on"}, "familyDns": {"on"}, "videoVoiceSetting": {"1"}}
	save := func() {
		f.Set("csrf", b.csrf())
		if loc := b.send("POST", "/parent/save", f, self).Header().Get("Location"); !strings.Contains(loc, "ok=saved") {
			t.Fatal(loc)
		}
	}
	save()
	if !read() || !r.cfg.Accounts[0].VideoVoiceOff {
		t.Fatal("opt-out not persisted")
	}
	f.Del("videoVoiceSetting")
	save()
	if !read() {
		t.Fatal("a legacy form must preserve the opt-out")
	}
	f.Set("videoVoiceSetting", "1")
	f.Set("videoVoice", "on")
	save()
	if read() {
		t.Fatal("parent could not restore local voice")
	}
}
