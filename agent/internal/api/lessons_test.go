package api

import (
	"html"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
)

// The shop and subject lessons follow the same consent path, and the parent reads one concrete skill and a
// dinner question in the chosen language.
func TestLessonSkillsReachParentPage(t *testing.T) {
	r := newRig(t)
	old := TutorKey
	defer func() { TutorKey = old }()
	TutorKey = "preview"
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	post := func(body string, code int) {
		t.Helper()
		if res := r.do(req{method: "POST", path: "/v1/tutor", body: body, token: tokA}); res.Code != code {
			t.Fatalf("%s got %d, expected %d", body, res.Code, code)
		}
	}
	post(`{"skill":"shop","event":"plan"}`, 403)
	b.login("2468")
	b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "action": {"enable"}}, base)
	for _, skill := range lessonSkills {
		post(`{"skill":"`+skill+`","event":"plan"}`, 200)
		post(`{"skill":"`+skill+`","event":"first"}`, 200)
		post(`{"skill":"`+skill+`","event":"first","answer":"x"}`, 400)
	}
	for _, lang := range []string{"en", "ka", "ru"} {
		page := html.UnescapeString(b.send("GET", "/parent?lang="+lang, nil, "").Body.String())
		for _, skill := range lessonSkills {
			note := lessonNotes[skill][lang]
			for _, i := range []int{0, 3} {
				if note[i] == "" || !strings.Contains(page, note[i]) {
					t.Fatalf("%s %s: missing %q", lang, skill, note[i])
				}
			}
		}
	}
}

// The shelf shows the shop lesson from age 6 and the subject cases from 6 to 12. The agent refuses a skill the
// child's age does not have, so it can never reach the parent's report.
func TestLessonSkillsByAge(t *testing.T) {
	young := []string{"cooling", "shop", "reading", "writing", "history", "geography"}
	want := map[string][]string{"6-8": young, "9-12": young, "13-15": {"cooling", "shop"}, "16-17": {"cooling", "shop"}, "3-5": nil, "": nil, "18": nil}
	for band, list := range want {
		for _, skill := range append([]string{"cooling", "", "poetry"}, lessonSkills...) {
			if got := allowedSkill(band, skill); got != slices.Contains(list, skill) {
				t.Errorf("%q at %q: allowed %v", skill, band, got)
			}
		}
	}
}
