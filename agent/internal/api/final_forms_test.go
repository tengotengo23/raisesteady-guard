package api

import (
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestWindowIdentityAndConflicts(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	form := func(path string) url.Values {
		page := b.send("GET", "/parent?lang=en", nil, "").Body.String()
		_, part, ok := strings.Cut(page, "action=\"/parent/"+path+"\"")
		if !ok {
			t.Fatal("missing form", path)
		}
		body, _, _ := strings.Cut(part, "</form>")
		f := url.Values{}
		for _, m := range regexp.MustCompile("type=\"hidden\" name=\"([^\"]+)\" value=\"([^\"]*)\"").FindAllStringSubmatch(body, -1) {
			f.Set(m[1], m[2])
		}
		if f.Get("accountID") != r.cfg.Accounts[0].SID || f.Get("snapshot") == "" {
			t.Fatal("missing identity or snapshot", path)
		}
		return f
	}
	pause := form("pause")
	f := form("save")
	f.Set("band", "9-12")
	f.Set("browseMin", "90")
	f.Set("videoMin", "45")
	f.Set("bedStart", "20:00")
	f.Set("bedEnd", "07:00")
	post := func(path string, f url.Values, want string) {
		t.Helper()
		if loc := b.send("POST", "/parent/"+path, f, self).Header().Get("Location"); !strings.Contains(loc, want) {
			t.Fatalf("%s got %s want %s", path, loc, want)
		}
	}
	r.cfg.Accounts[0], r.cfg.Accounts[1] = r.cfg.Accounts[1], r.cfg.Accounts[0]
	pause.Set("dur", "30")
	post("pause", pause, "ok=pause_saved")
	if r.cfg.Accounts[0].PauseUntil != "" || r.cfg.Accounts[1].PauseUntil == "" {
		t.Fatal("wrong account")
	}
	post("save", f, "ok=saved")
	f.Set("searches", "on")
	post("save", f, "err=changed")
	for _, lang := range []string{"en", "ka", "ru"} {
		for _, sec := range []string{"limits", "browsers", "news"} {
			page := b.send("GET", "/parent?err=changed&sec="+sec+"&lang="+lang, nil, "").Body.String()
			if !strings.Contains(page, T(lang, "changed")) {
				t.Fatal("missing conflict notice", lang, sec)
			}
		}
	}
	if !r.cfg.Accounts[1].SearchesOff {
		t.Fatal("revived searches")
	}
	post("pause", pause, "err=changed")
	r.cfg.Accounts = r.cfg.Accounts[:1]
	post("pause", pause, "err=changed")
	if r.cfg.Accounts[0].PauseUntil != "" {
		t.Fatal("removed child replaced")
	}
}
func TestExplicitTopicChoices(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	keys := []string{"nasa", "monuments", "politics"}
	for _, lang := range []string{"en", "ka", "ru"} {
		page := b.send("GET", "/parent?lang="+lang, nil, "").Body.String()
		for _, k := range keys {
			if strings.Index(page, "name=\"cat_"+k+"\"") <= strings.Index(page, "name=\"cat_bait\"") || !strings.Contains(page, T(lang, "cat_"+k)) {
				t.Fatal("missing choice", lang, k)
			}
		}
	}
	f := url.Values{"a": {"0"}, "csrf": {b.csrf()}, "band": {"9-12"}, "browseMin": {"90"}, "videoMin": {"45"}, "bedStart": {"20:00"}, "bedEnd": {"07:00"}, "topics": {"on"}, "cat_origins": {"on"}}
	for _, mask := range []int{0, 1, 2, 3, 4, 5, 6, 7, 0} {
		f.Set("optionalTopics", "1")
		for i, k := range keys {
			f.Del("cat_" + k)
			if mask&(1<<i) != 0 {
				f.Set("cat_"+k, "on")
			}
		}
		send := func() {
			if loc := b.send("POST", "/parent/save", f, self).Header().Get("Location"); !strings.Contains(loc, "ok=saved") {
				t.Fatal(loc)
			}
		}
		send()
		f.Del("optionalTopics")
		for _, k := range keys {
			f.Del("cat_" + k)
		}
		send()
		state := decodeState(t, r.do(req{path: "/v1/state", token: tokA}))
		for i, k := range keys {
			v, ok := state.Cats[k]
			if !ok || v != (mask&(1<<i) != 0) || r.cfg.Accounts[1].Cats()[k] || !state.Cats["origins"] {
				t.Fatal(k, strconv.Itoa(mask))
			}
		}
	}
}
