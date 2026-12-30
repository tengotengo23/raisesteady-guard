package api

import (
	"net/url"
	"regexp"
	"strings"
	"testing"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/news"
)

type familyNews struct{ calls int }

func (f *familyNews) Items() []news.Item { return nil }
func (f *familyNews) Blog(lang string) []news.Item {
	f.calls++
	return []news.Item{{ID: "post-ab", Link: "https://raisesteady.com/blogs/book", Title: map[string]string{lang: "A story & a book"}, Date: "2026-01-01"}}
}

func TestBlogOnlyForUnlockedParent(t *testing.T) {
	r := newRig(t)
	f := &familyNews{}
	r.s.News = f
	b := newBrowser(t, r)
	r.cfg.News = core.NewsOn
	page := func() string { return b.send("GET", "/parent?lang=en", nil, "").Body.String() }
	if strings.Contains(page(), "parent-articles") || f.calls != 0 {
		t.Fatal("read before login")
	}
	r.cfg.News = core.NewsOff
	b.login("2468")
	if strings.Contains(page(), "A story") || f.calls != 0 {
		t.Fatal("read when off")
	}
	r.cfg.News = core.NewsOn
	html := page()
	for _, term := range []string{"A story &amp; a book", "From the RaiseSteady blog", "Submit an idea", "Report a problem privately", `href="mailto:info@raisesteady.com?subject=RaiseSteady%20Guard%20idea"`, `href="mailto:info@raisesteady.com?subject=RaiseSteady%20Guard%20private%20report"`, "Join development on GitHub", "noopener noreferrer"} {
		if !strings.Contains(html, term) {
			t.Errorf("missing %s", term)
		}
	}
	b.send("POST", "/parent/news", url.Values{"csrf": {b.csrf()}, "action": {"hide"}, "id": {"post-ab"}}, self)
	if strings.Contains(page(), "A story") {
		t.Fatal("hidden post returned")
	}
}

// Ideas, content reports and private problem reports are drafts in the parent's own email app (P2-418). Guard hands
// over an address and a subject: no text, no name and no history, in every language and for every child.
func TestFeedbackRoutesAreEmptyDrafts(t *testing.T) {
	r := newRig(t)
	b := newBrowser(t, r)
	mail := regexp.MustCompile(`mailto:[^"]*`)
	to := "mailto:info@raisesteady.com?subject=RaiseSteady%20Guard%20"
	want := []string{to + "idea", to + "content%20report", to + "private%20report"}
	if got := mail.FindAllString(b.send("GET", "/parent", nil, "").Body.String(), -1); len(got) != 0 {
		t.Fatalf("before the PIN: %v", got)
	}
	b.login("2468")
	for _, lang := range []string{"en", "ka", "ru"} {
		for _, child := range []string{"0", "1"} {
			html := b.send("GET", "/parent?a="+child+"&lang="+lang, nil, "").Body.String()
			if got := mail.FindAllString(html, -1); strings.Join(got, " ") != strings.Join(want, " ") {
				t.Errorf("%s, child %s: %v", lang, child, got)
			}
			for _, key := range []string{"idea", "ideaNotice", "content", "contentNotice", "concern", "concernNotice"} {
				if !strings.Contains(html, T(lang, key)) {
					t.Errorf("%s, child %s: %s is missing", lang, child, key)
				}
			}
		}
	}
}

func TestParentLearningSettings(t *testing.T) {
	r := newRig(t)
	b := newBrowser(t, r)
	b.login("2468")
	form := url.Values{"csrf": {b.csrf()}, "a": {"0"}, "band": {"9-12"}, "browseMin": {"90"}, "videoMin": {"45"}, "bedStart": {"20:00"}, "bedEnd": {"07:00"}, "learningSettings": {"1"}, "blockAI": {"on"}, "screenedOnly": {"on"}, "bibleAllowed": {"on"}}
	if loc := b.send("POST", "/parent/save", form, self).Header().Get("Location"); !strings.Contains(loc, "ok=saved") {
		t.Fatal(loc)
	}
	state := func(tok string) State { return decodeState(t, r.do(req{path: "/v1/state", token: tok})) }
	a, sib := state(tokA), state(tokB)
	if !a.ScreenedOnly || !a.BlockAI || !a.BibleAllowed || sib.ScreenedOnly || sib.BlockAI || sib.BibleAllowed {
		t.Fatal("wrong per-account switches")
	}
	for _, lang := range []string{"en", "ka", "ru"} {
		html := b.send("GET", "/parent?a=0&lang="+lang, nil, "").Body.String()
		for _, key := range []string{"blockAI", "screenedOnly", "bibleAllowed"} {
			if !strings.Contains(html, `name="`+key+`"`) || !strings.Contains(html, T(lang, key)) {
				t.Errorf("missing %s %s", lang, key)
			}
		}
	}
	form.Del("learningSettings")
	form.Del("blockAI")
	b.send("POST", "/parent/save", form, self)
	if !state(tokA).BlockAI {
		t.Fatal("stale form cleared AI limit")
	}
	form.Set("learningSettings", "1")
	b.send("POST", "/parent/save", form, self)
	if state(tokA).BlockAI {
		t.Fatal("AI limit did not clear")
	}
}

func TestPlaybackIsOptionalAndLocalToToday(t *testing.T) {
	r := newRig(t)
	b := newBrowser(t, r)
	b.login("2468")
	send := func(id string) State {
		return decodeState(t, r.do(req{method: "POST", path: "/v1/usage", token: tokA, body: `{"browser":"chrome","playingVideo":"` + id + `"}`}))
	}
	page := func(n string) string { return b.send("GET", "/parent?lang=en&a="+n, nil, "").Body.String() }
	const id = "aBcD1234-_x"
	if send(id).ShowPlayback || strings.Contains(page("0"), id) {
		t.Fatal("playback default")
	}
	r.cfg.Accounts[0].ShowPlayback = true
	if strings.Contains(page("0"), id) {
		t.Fatal("retroactive recording")
	}
	if !send(id).ShowPlayback {
		t.Fatal("state flag")
	}
	send(id)
	send("invalid?query")
	if strings.Count(page("0"), "watch?v="+id) != 1 || strings.Contains(page("1"), id) || strings.Contains(page("0"), "invalid?query") {
		t.Fatal("parent report")
	}
	r.now = r.now.AddDate(0, 0, 1)
	b.login("2468")
	if strings.Contains(page("0"), id) {
		t.Fatal("yesterday")
	}
	send(id)
	before := r.cfg.Accounts[0]
	form := url.Values{"csrf": {b.csrf()}, "a": {"0"}, "band": {"9-12"}, "browseMin": {"90"}, "videoMin": {"45"}, "bedStart": {"20:00"}, "bedEnd": {"07:00"}, "learningSettings": {"1"}}
	b.send("POST", "/parent/save", form, self)
	if r.cfg.Accounts[0].ShowPlayback {
		t.Fatal("did not turn off")
	}
	r.s.playbackToday(before, id)
	r.cfg.Accounts[0].ShowPlayback = true
	if strings.Contains(page("0"), id) {
		t.Fatal("switch off did not erase playback")
	}
}
