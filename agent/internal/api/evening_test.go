package api

import (
	"strings"
	"testing"
)

func TestEveningFamilyDisclosure(t *testing.T) {
	old, host := TutorKey, TutorAccountURL
	defer func() { TutorKey, TutorAccountURL = old, host }()
	TutorKey, TutorAccountURL = "fixture", "https://fixture.invalid/guard-ai/"
	_, b := nowRig(t, anaOK, lukaOld)
	for _, lang := range []string{"en", "ka", "ru"} {
		page := func(id string) string {
			return b.send("GET", "/parent?lang="+lang+"&a="+id, nil, "").Body.String()
		}
		older, younger := page("1"), page("0")
		for _, key := range []string{"eveningPaid", "ready_cost", "ready_sent", "studyShared"} {
			if !strings.Contains(older, T(lang, key)) || strings.Contains(younger, T(lang, key)) {
				t.Fatalf("unexpected disclosure placement %s %s", lang, key)
			}
		}
		if strings.Contains(older, `name="online" checked`) {
			t.Fatal("online must be optional")
		}
	}
}

func TestEveningPlanOnlyForParent(t *testing.T) {
	r, b := nowRig(t, anaOK, lukaOld)
	const start = `id="evening-plan"`
	anon := newBrowser(t, r)
	if strings.Contains(anon.send("GET", "/parent", nil, "").Body.String(), start) {
		t.Fatal("plan before login")
	}
	before := r.saves
	a := &r.cfg.Accounts[0]
	a.BrowseMin = 75
	a.VideoMin = 25
	a.Bedtime.Start = "20:15"
	a.Weekend.On = true
	a.Weekend.BrowseMin = 95
	a.Weekend.VideoMin = 35
	a.Weekend.Bedtime.Start = "21:15"
	a.Weekend.Bedtime.End = "08:00"
	a.Homework.On = true
	a.Homework.Start = "16:35"
	a.Homework.End = "17:20"
	for _, lang := range []string{"en", "ka", "ru"} {
		for _, key := range []string{"eveningTitle", "eveningTalk", "eveningRegular", "eveningCheck", "eveningGuide", "eveningWeekend", "eveningTimes", "eveningPaid", "ready_sent", "ready_cost", "studyPlan", "studyQuota", "studyShared"} {
			if strs[key][lang] == "" || (lang != "en" && T(lang, key) == T("en", key)) {
				t.Errorf("missing %s / %s", lang, key)
			}
		}
		for _, id := range []string{"0", "1"} {
			page := b.send("GET", "/parent?lang="+lang+"&a="+id, nil, "").Body.String()
			_, rest, ok := strings.Cut(page, start)
			card, _, closed := strings.Cut(rest, "</details>")
			if !ok || !closed {
				t.Fatal("missing review in parent view")
			}
			_, overview, found := strings.Cut(page, `class="card overview"`)
			overview, _, ended := strings.Cut(overview, "</section>")
			if !found || !ended || strings.Contains(overview, start) {
				t.Fatal("the plan must stay separate from playback history")
			}
			want := []string{T(lang, "eveningTitle"), T(lang, "eveningTalk"), `href="#limits-h"`, `href="#browsers-h"`, `href="#privacy-h"`}
			deny := []string{"<form", "<input", "<script", "https://", tokA, tokB, "USD"}
			if id == "0" {
				want = append(want, "75 ", "25 ", "20:15", "16:35", "17:20", "21:15", "95 ", "35 ", T(lang, "eveningWeekend"))
				deny = append(deny, "22:00")
			} else {
				want = append(want, "22:00", T(lang, "eveningCheck"))
				deny = append(deny, "20:15", "16:35", "21:15", T(lang, "eveningWeekend"))
			}
			for _, v := range want {
				if !strings.Contains(card, v) {
					t.Errorf("missing plan field %s %s %s", lang, id, v)
				}
			}
			for _, v := range deny {
				if strings.Contains(card, v) {
					t.Errorf("unexpected plan content %s %s", lang, id)
				}
			}
		}
	}
	if r.saves != before {
		t.Fatal("view changed settings")
	}
	r.cfg.SetupPending = true
	if strings.Contains(b.send("GET", "/parent", nil, "").Body.String(), start) {
		t.Fatal("plan during setup")
	}
}
