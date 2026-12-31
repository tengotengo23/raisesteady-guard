package api

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// The science lesson "Which cup cools faster?" (P2-416) uses the free learning coach's local path. It is open from
// age 6, a due maths review never takes over its plan, the parent sees one thing solved alone (never after a retry
// only) and a question for dinner, and turning the coach off erases it.
func TestCoolingLessonReport(t *testing.T) {
	for band, want := range map[string]bool{"3-5": false, "6-8": true, "9-12": true, "13-15": true, "16-17": true, "": false, "18+": false} {
		if allowedSkill(band, "cooling") != want {
			t.Fatalf("cooling for band %q: got %v", band, !want)
		}
	}
	for key, langs := range coolStrs {
		for _, lang := range []string{"en", "ka", "ru"} {
			if strings.TrimSpace(langs[lang]) == "" {
				t.Fatalf("%s has no %s text", key, lang)
			}
		}
	}

	r := newRig(t)
	old := TutorKey
	defer func() { TutorKey = old }()
	TutorKey = "local" // The free build.
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	post := func(body, tok string, code int) string {
		t.Helper()
		res := r.do(req{method: "POST", path: "/v1/tutor", body: body, token: tok})
		if res.Code != code {
			t.Fatalf("%s got %d, expected %d", body, res.Code, code)
		}
		return res.Body.String()
	}
	const plan = `{"skill":"cooling","event":"plan"}`
	post(plan, tokA, 403) // Off until the parent turns the coach on.
	b.login("2468")
	for _, a := range []string{"0", "1"} {
		b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {a}, "action": {"enable"}}, base)
	}
	if got := post(plan, tokA, 200); !strings.Contains(got, `"skill":"cooling"`) || !strings.Contains(got, `"review":false`) {
		t.Fatalf("first plan: %s", got)
	}

	// A maths review is due for the 13–15 profile: it may take over a maths plan, never the science lesson.
	post(`{"skill":"groups","event":"hinted"}`, tokB, 200)
	post(`{"skill":"groups","event":"retry"}`, tokB, 200)
	r.now = r.now.Add(24 * time.Hour)
	if got := post(`{"skill":"brackets","event":"plan"}`, tokB, 200); !strings.Contains(got, `"skill":"groups"`) {
		t.Fatalf("control: the maths plan should switch to the due review: %s", got)
	}
	if got := post(plan, tokB, 200); !strings.Contains(got, `"skill":"cooling"`) || !strings.Contains(got, `"review":false`) {
		t.Fatalf("the science plan was taken over: %s", got)
	}

	// Practice with hints, then a pair done alone that needed a second try: practised, not solved alone.
	post(`{"skill":"cooling","event":"hinted"}`, tokA, 200)
	post(`{"skill":"cooling","event":"retry"}`, tokA, 200)
	b.login("2468")
	page := b.send("GET", "/parent?lang=en", nil, "").Body.String()
	for _, want := range []string{"Science: which cup cools faster", "Practised with help", "A question for dinner"} {
		if !strings.Contains(page, want) {
			t.Fatalf("parent page has no %q", want)
		}
	}
	if strings.Contains(page, "Solved alone, first try") {
		t.Fatal("a retry reads as solved alone")
	}
	// A new pair solved alone on the first try.
	post(`{"skill":"cooling","event":"first"}`, tokA, 200)
	page = b.send("GET", "/parent?lang=en", nil, "").Body.String()
	if !strings.Contains(page, "Solved alone, first try") || strings.Contains(page, "Practised with help") {
		t.Fatal("the first try alone is not reported")
	}
	if p := r.s.Store.Tutor(kidA, "cooling", "plan"); p.First != 1 || p.Checks != 2 || p.Hinted != 1 {
		t.Fatalf("counts: %+v", p)
	}
	// The next day, a pair alone comes first ("Back to an earlier idea").
	r.now = r.now.Add(24 * time.Hour)
	if got := post(plan, tokA, 200); !strings.Contains(got, `"review":true`) {
		t.Fatalf("no later check: %s", got)
	}
	b.login("2468")
	b.send("POST", "/parent/tutor", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "action": {"disable"}}, base)
	post(plan, tokA, 403)
	if p := r.s.Store.Tutor(kidA, "cooling", "plan"); p.Guided+p.Checks != 0 {
		t.Fatalf("not erased: %+v", p)
	}
}
