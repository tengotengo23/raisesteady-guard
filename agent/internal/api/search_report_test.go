package api

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// part is one block of the page, from its id to the next heading of the same kind.
func part(t *testing.T, page, id string) string {
	t.Helper()
	i := strings.Index(page, `id="`+id+`"`)
	if i < 0 {
		return ""
	}
	page = page[i:]
	if j := strings.Index(page, "<h3"); j > 0 {
		page = page[:j]
	}
	if j := strings.Index(page, "</section>"); j > 0 {
		page = page[:j]
	}
	return page
}

func TestReportShowsSubjectsInGroupsOfFive(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	see := func(lang string) string {
		t.Helper()
		return part(t, b.send("GET", "/parent?a=0&lang="+lang, nil, "").Body.String(), "subjects-h")
	}
	has := func(block string, wants ...string) {
		t.Helper()
		for _, w := range wants {
			if !strings.Contains(block, w) {
				t.Errorf("lacks %q in:\n%s", w, block)
			}
		}
	}
	waiting := map[string]string{"en": "no up-to-date browser extension has checked in", "ka": "განახლებული გაფართოება ჯერ არ გამოჩენილა", "ru": "обновлённое расширение ещё не вышло на связь"}
	on := map[string]string{"en": "Counting is on.", "ka": "დათვლა ჩართულია.", "ru": "Подсчёт включён."}
	off := map[string]string{"en": "Counting is off", "ka": "დათვლა გამორთულია", "ru": "Подсчёт выключен"}
	none := map[string]string{"en": "No full group of five yet.", "ka": "სრული ხუთეული ჯერ არ შემდგარა.", "ru": "Полной группы из пяти пока нет."}
	for _, l := range []string{"en", "ka", "ru"} {
		has(see(l), waiting[l], none[l])
	}
	st, _ := r.report(t, tokA, "")
	r.report(t, tokA, batch(st.SearchSummaryKey, batch1, `"learning":15,"creative":5`))
	r.now = r.now.Add(6 * 24 * time.Hour)
	st, _ = r.report(t, tokA, "")
	r.report(t, tokA, batch(st.SearchSummaryKey, batch2, `"learning":5`))
	b.login("2468") // the parent's ten minutes are over
	has(see("en"), "Search subjects, last 7 days", on["en"], "<span>Learning</span>", "at least 20", "<span>Creative activities</span>", "at least 5", "does not keep the words")
	has(see("ka"), "ძიების თემები, ბოლო 7 დღე", on["ka"], "<span>სწავლა</span>", "მინიმუმ 20", "<span>შემოქმედება</span>", "მინიმუმ 5")
	has(see("ru"), "Темы запросов за 7 дней", on["ru"], "<span>Учёба</span>", "не меньше 20", "<span>Творчество</span>", "не меньше 5")
	if en := see("en"); strings.Contains(en, "Nature") || strings.Contains(en, none["en"]) || strings.Contains(en, waiting["en"]) {
		t.Errorf("a subject without a full group is listed, or the state is wrong:\n%s", en)
	}
	// The other child sees nothing of this.
	if other := part(t, b.send("GET", "/parent?a=1&lang=en", nil, "").Body.String(), "subjects-h"); strings.Contains(other, "at least") || !strings.Contains(other, waiting["en"]) {
		t.Errorf("Luka's report:\n%s", other)
	}
	// Switched off: it says so, and the earlier totals stay for the parent to see.
	r.setSettings(0, func(s *core.Settings) { s.SearchesOff = true })
	for _, l := range []string{"en", "ka", "ru"} {
		block := see(l)
		has(block, off[l])
		if strings.Contains(block, on[l]) {
			t.Errorf("%s says on and off", l)
		}
	}
	has(see("en"), "at least 20")
	r.now = r.now.Add(24 * time.Hour)
	b.login("2468")
	if en := see("en"); !strings.Contains(en, "at least 5") || strings.Contains(en, "at least 20") {
		t.Errorf("the first day has left the seven days:\n%s", en)
	}
}

func TestReportSaysWhenParentModeStopsCounting(t *testing.T) {
	r := newRig(t)
	r.s.Access = &AccessGate{Read: func() (Console, bool) { return Console{ID: 1, SID: kidA, Logon: 5, Last: r.now}, true }}
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	r.report(t, tokA, "")
	b.send("POST", "/parent/access", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "mode": {"parent"}, "idle": {"17"}}, base)
	b.login("2468")
	for l, want := range map[string]string{"en": "Counting is paused while Parent mode is on.", "ka": "დათვლა შეჩერებულია, სანამ მშობლის რეჟიმი ჩართულია.", "ru": "Подсчёт приостановлен, пока включён режим родителя."} {
		if block := part(t, b.send("GET", "/parent?a=0&lang="+l, nil, "").Body.String(), "subjects-h"); !strings.Contains(block, want) {
			t.Errorf("%s lacks %q:\n%s", l, want, block)
		}
	}
}

// The switch explains the new report, and no language still promises the words.
func TestSearchTextsPromiseOnlySubjects(t *testing.T) {
	r := newRig(t)
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	for l, want := range map[string][]string{
		"en": {"Show search subjects in the report", "learning, nature and creative activities, in groups of five", "never shows what your child typed", "search subjects in groups of five (if switched on)"},
		"ka": {"ძიების თემების ჩვენება ანგარიშში", "სწავლის, ბუნებისა და შემოქმედების თემებზე, ხუთეულებად", "არასოდეს აჩვენებს, რა აკრიფა ბავშვმა", "ძიების თემები ხუთეულებად (თუ ჩართულია)"},
		"ru": {"Показывать темы запросов в отчёте", "об учёбе, природе и творчестве группами по пять", "никогда не показывает, что набирал ребёнок", "темы запросов группами по пять (если включено)"},
	} {
		page := b.send("GET", "/parent?a=0&lang="+l, nil, "").Body.String()
		for _, w := range want {
			if !strings.Contains(page, w) {
				t.Errorf("%s lacks %q", l, w)
			}
		}
		for _, old := range []string{"up to 50 a day", "DuckDuckGo", "დღეში 50-მდე", "до 50 в день", `id="words-h"`} {
			if strings.Contains(page, old) {
				t.Errorf("%s still has %q", l, old)
			}
		}
	}
}

func oldWordsRig(t *testing.T) (*rig, *browser) {
	t.Helper()
	r := newRig(t)
	path := filepath.Join(t.TempDir(), "usage.json")
	data := `{"accounts":{"` + kidA + `":{"2026-11-02":{"searches":{"volcano facts":2}},"2026-11-03":{"browseSec":120,"searches":{"am i ill":1}}},"` +
		kidB + `":{"2026-11-03":{"searches":{"chess openings":1}}}}}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(path, func() time.Time { return r.now })
	if err != nil {
		t.Fatal(err)
	}
	r.s.Store = st
	b := &browser{r: r, t: t, cookies: map[string]*http.Cookie{}}
	b.login("2468")
	return r, b
}

func TestEarlierWordsOpenOnlyOnPurpose(t *testing.T) {
	_, b := oldWordsRig(t)
	for l, want := range map[string][]string{
		"en": {"Search words saved earlier", "can include private questions", "without opening it", "Show the list", "Delete the list"},
		"ka": {"ადრე შენახული საძიებო სიტყვები", "პირადი კითხვები", "გახსნის გარეშეც", "სიის ჩვენება", "სიის წაშლა"},
		"ru": {"Сохранённые раньше слова из поиска", "личные вопросы", "не открывая", "Показать список", "Удалить список"},
	} {
		page := b.send("GET", "/parent?a=0&lang="+l, nil, "").Body.String()
		block := part(t, page, "words-h")
		for _, w := range want {
			if !strings.Contains(block, w) {
				t.Errorf("%s lacks %q in:\n%s", l, w, block)
			}
		}
		for _, word := range []string{"volcano", "am i ill", "chess"} {
			if strings.Contains(page, word) {
				t.Errorf("%s: the page shows %q before the parent opens the list", l, word)
			}
		}
	}
	// The day of the report does not open them either.
	if page := b.send("GET", "/parent?a=0&lang=en&day=2026-11-02", nil, "").Body.String(); strings.Contains(page, "volcano") {
		t.Error("picking a day opens the old words")
	}
	page := b.send("GET", "/parent?a=0&lang=en&words=1", nil, "").Body.String()
	block := part(t, page, "words-h")
	for _, w := range []string{"2026-11-02", "volcano facts", "2026-11-03", "am i ill", "Hide the list", "Delete the list"} {
		if !strings.Contains(block, w) {
			t.Errorf("the opened list lacks %q:\n%s", w, block)
		}
	}
	if strings.Contains(page, "chess") {
		t.Error("the other child's words are in the list")
	}
}

func TestEarlierWordsAreDeletedForGood(t *testing.T) {
	r, b := oldWordsRig(t)
	form := func(csrf string) url.Values {
		return url.Values{"csrf": {csrf}, "a": {"0"}, "lang": {"en"}, "action": {"delete"}}
	}
	if w := b.send("POST", "/parent/words", form("wrong"), self); r.s.Store.OldSearchDays(kidA) != 2 {
		t.Fatalf("deleted without the form's own key: %d", w.Code)
	}
	b.login("2468")
	if loc := b.send("POST", "/parent/words", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "lang": {"en"}, "action": {"other"}}, self).Header().Get("Location"); !strings.Contains(loc, "err=bad_input") || r.s.Store.OldSearchDays(kidA) != 2 {
		t.Fatalf("an unknown action: %s", loc)
	}
	w := b.send("POST", "/parent/words", form(b.csrf()), self)
	loc := w.Header().Get("Location")
	if !strings.Contains(loc, "ok=words_deleted") {
		t.Fatalf("answer %d %q", w.Code, loc)
	}
	data, _ := os.ReadFile(r.s.Store.Path)
	if strings.Contains(string(data), "volcano") || strings.Contains(string(data), "am i ill") || !strings.Contains(string(data), "chess openings") {
		t.Fatal("the file must lose this child's words, and only these")
	}
	if r.s.Store.Today(kidA).BrowseSec != 120 {
		t.Error("the time of the day must stay")
	}
	page := b.send("GET", loc, nil, "").Body.String()
	if !strings.Contains(page, "The saved search words were deleted.") {
		t.Error("the parent gets no answer")
	}
	if strings.Contains(page, "Show the list") {
		t.Error("an empty list is still offered")
	}
}

func TestEarlierWordsWhenTheDiskRefuses(t *testing.T) {
	r, b := oldWordsRig(t)
	r.s.Store.Path = filepath.Join(filepath.Dir(r.s.Store.Path), "missing", "usage.json")
	loc := b.send("POST", "/parent/words", url.Values{"csrf": {b.csrf()}, "a": {"0"}, "lang": {"en"}, "action": {"delete"}}, self).Header().Get("Location")
	if !strings.Contains(loc, "err=words_kept") {
		t.Fatalf("a deletion that did not reach the disk is called done: %q", loc)
	}
	for l, want := range map[string]string{"en": "could not remove the words from the disk", "ka": "სიტყვები დისკიდან ვერ წაშალა", "ru": "не смог удалить слова с диска"} {
		if page := b.send("GET", "/parent?a=0&sec=words&err=words_kept&lang="+l, nil, "").Body.String(); !strings.Contains(page, want) {
			t.Errorf("%s lacks %q", l, want)
		}
	}
}
