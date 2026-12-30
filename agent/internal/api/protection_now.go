package api

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// P2-416: "Right now" on the parent page answers "Who is protected right now?" for the open
// account: whose browsers report with the right version, the mode and its minutes, the time
// left today, the next boundary, the requests waiting and the one thing to do next.
// Each browser row names its problem and the steps that fix it; "Check again" looks for the
// browsers again and reads their latest reports. It writes no policy and changes no setting.

type nowView struct {
	Status   string // one sentence: who is protected
	AllClear bool   // every browser found for this account reports with Guard's version
	Mode     string // Child mode, or the adult mode and its minutes
	Adult    bool   // Parent or Together is on: Return to Child is the main button
	Idle     string // how adult access ends, shown with Return to Child
	Left     string // time left today
	Next     string // the next boundary, or the one in force
	Requests string
	Action   string // the one thing to do (a link), empty when nothing is needed
	Href     string
	Checked  string // "Guard looked again at 15:00", right after Check again
}

func tf(lang, key string, a ...any) string { return fmt.Sprintf(T(lang, key), a...) }

// newerThan compares dotted version numbers: 1 when a is newer than b, -1 when older,
// 0 when equal and 2 when either is not plain numbers.
func newerThan(a, b string) int {
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < max(len(pa), len(pb)); i++ {
		var x, y int
		for _, p := range []struct {
			parts []string
			n     *int
		}{{pa, &x}, {pb, &y}} {
			if i >= len(p.parts) {
				continue
			}
			n, err := strconv.Atoi(p.parts[i])
			if err != nil || n < 0 || p.parts[i] != strconv.Itoa(n) {
				return 2
			}
			*p.n = n
		}
		if x != y {
			if x > y {
				return 1
			}
			return -1
		}
	}
	return 0
}

// policyPage is where each browser lists the policies Guard wrote.
func policyPage(name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.Contains(n, "firefox"):
		return "about:policies"
	case strings.Contains(n, "edge"):
		return "edge://policy"
	case strings.Contains(n, "brave"):
		return "brave://policy"
	}
	return "chrome://policy"
}

// fillFix names the row's kind of problem and the steps that fix it.
func fillFix(v *browserView, b BrowserStatus, expected, lang string) {
	order := 2
	if b.ExtensionVersion != "" && expected != "" {
		order = newerThan(b.ExtensionVersion, expected)
	}
	seen := b.State == "active" || b.LastContact != "" || b.AgoMin > 0
	switch {
	case b.State == "closed":
		v.Kind = "unsupported"
	case b.State == "unverified":
		v.Kind = "unverified"
	case b.State == "waiting":
		v.Kind = "waiting"
	case !seen:
		v.Kind = "missing"
	case order == -1:
		v.Kind = "outdated"
	case order == 1:
		v.Kind = "mismatch"
	case b.State == "set":
		v.Kind = "stale"
	case order == 2:
		v.Kind = "unknown"
	default:
		v.Kind = "ok"
	}
	v.Label = T(lang, "kind_"+v.Kind)
	step := func(key string, arg ...any) { v.Fix = append(v.Fix, tf(lang, key, arg...)) }
	switch v.Kind {
	case "unverified":
		step("fix_policy")
		step("fix_menu", policyPage(b.Name))
	case "outdated":
		step("fix_quit", b.Name)
		step("fix_reopen", b.Name)
		step("fix_store")
		step("fix_again")
	case "mismatch":
		step("fix_newer")
		step("fix_again")
	case "unknown":
		if expected == "" {
			step("fix_dev")
			return
		}
		step("fix_quit", b.Name)
		step("fix_reopen", b.Name)
		step("fix_again")
	case "missing":
		step("fix_open", b.Name)
		step("fix_menu", policyPage(b.Name))
		step("fix_wait2")
	case "stale":
		step("fix_stale", b.Name)
		step("fix_wait2")
	case "waiting":
		step("fix_wait", b.Name)
		step("fix_signout", b.Name)
		step("fix_again")
	case "unsupported":
		step("fix_closed", b.Name)
		step("fix_remove", b.Name)
	}
}

// rowFor keeps one account's browsers apart from another's. Rows without an account
// (browsers Guard cannot protect, or a computer with one protected account) concern every page.
func rowFor(b BrowserStatus, a core.Account) bool {
	if b.SID != "" {
		return b.SID == a.SID
	}
	return b.Account == "" || b.Account == a.Name
}

func (s *Server) fillNow(d *pageData, cfg core.Config, i int, lang string, rechecked bool) {
	acct := cfg.Accounts[i]
	now := s.now()
	n := &nowView{Mode: T(lang, "now_child")}
	supported, bad, first, stale := 0, 0, -1, -1
	for j, b := range d.Browsers {
		if b.Kind != "unsupported" {
			supported++
		}
		switch {
		case b.Kind == "ok":
		case b.Kind == "stale":
			bad++
			if stale < 0 {
				stale = j
			}
		default:
			bad++
			if first < 0 {
				first = j
			}
		}
	}
	switch {
	case len(d.Browsers) == 0:
		n.Status = tf(lang, "now_none", d.AccountName)
	case supported == 0:
		n.Status = tf(lang, "now_unsupported", d.AccountName)
	case bad == 0:
		n.Status, n.AllClear = tf(lang, "now_ok", d.AccountName), true
	default:
		n.Status = tf(lang, "now_bad", bad, len(d.Browsers))
	}
	if v := d.Access; v != nil && v.Mode != "child" {
		mins := (v.Seconds + 59) / 60
		switch {
		case v.Supervised:
			n.Mode = tf(lang, "now_video", mins)
		case v.Mode == "together":
			n.Mode = tf(lang, "now_together", mins)
		default:
			n.Mode = tf(lang, "now_parent", mins)
		}
		n.Adult, n.Idle = true, tf(lang, "now_idle", v.Idle)
		if v.Supervised {
			n.Idle = tf(lang, "now_video_idle", v.Idle)
		}
	}
	browse, video := acct.LimitsOn(now)
	day := s.Store.Today(acct.SID)
	left := func(limit, used int) string {
		if limit >= 1440 {
			return T(lang, "now_nolimit")
		}
		sec := (limit+day.ExtraMin)*60 - used
		if sec <= 0 {
			return T(lang, "now_usedup")
		}
		return tf(lang, "now_minleft", (sec+59)/60)
	}
	n.Left = tf(lang, "now_left", left(browse, day.BrowseSec), left(video, day.VideoSec))
	switch paused, until := acct.PausedAt(now); {
	case paused:
		n.Next = tf(lang, "pause_on", until.Format("15:04"))
	case acct.BedtimeActiveAt(now):
		n.Next = tf(lang, "now_bed_on", acct.BedtimeNow(now).End)
	case acct.HomeworkActive(now):
		n.Next = tf(lang, "now_hw_on", acct.Homework.End)
	default:
		cut := store.FinishCutoff(acct, now)
		y, m, dd := now.Date()
		switch hm := cut.Format("15:04"); {
		case cut.Equal(time.Date(y, m, dd+1, 0, 0, 0, 0, now.Location())):
			n.Next = T(lang, "now_midnight")
		case hm == acct.NightBedtime(now.Weekday()).Start:
			n.Next = tf(lang, "now_bed_at", hm)
		default:
			n.Next = tf(lang, "now_hw_at", hm)
		}
	}
	reqs := 0
	for _, q := range d.Requests {
		if q.Account == i {
			reqs++
		}
	}
	n.Requests = T(lang, "now_noreqs")
	if reqs > 0 {
		n.Requests = tf(lang, "now_reqs", reqs)
	}
	switch {
	case first >= 0:
		n.Action, n.Href = tf(lang, "now_fix", d.Browsers[first].Name), fmt.Sprintf("#fix-%d", first)
	case reqs > 0:
		n.Action, n.Href = T(lang, "now_answer"), "#requests-h"
	case stale >= 0:
		n.Action, n.Href = tf(lang, "now_check", d.Browsers[stale].Name), fmt.Sprintf("#fix-%d", stale)
	}
	if rechecked {
		s.recheckMu.Lock()
		at := s.recheckAt
		s.recheckMu.Unlock()
		if !at.IsZero() {
			n.Checked = tf(lang, "now_checked", at.Format("15:04"))
		}
	}
	d.Now = n
}

// handleRecheck looks for the browsers again (the parent pressed Check again). The page that
// follows reads every browser's latest report; nothing is written.
func (s *Server) handleRecheck(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	if s.Recheck != nil {
		s.Recheck()
	}
	s.recheckMu.Lock()
	s.recheckAt = s.now()
	s.recheckMu.Unlock()
	sec := "now"
	if r.PostFormValue("sec") == "browsers" {
		sec = "browsers"
	}
	s.redirect(w, r, lang, "ok", "rechecked", "a", strconv.Itoa(formAccount(r, s.Config())), "sec", sec)
}

func init() {
	for k, v := range nowStrs {
		strs[k] = v
	}
}

// nowStrs are the P2-416 strings, kept together for review. Every key has en, ka and ru.
var nowStrs = map[string]map[string]string{
	"now_h":           {"en": "Right now", "ka": "ახლა", "ru": "Сейчас"},
	"now_ok":          {"en": "Guard is working in every browser it found for %s.", "ka": "%s: Guard მუშაობს ყველა ნაპოვნ ბრაუზერში.", "ru": "%s: Guard работает во всех найденных браузерах."},
	"now_bad":         {"en": "Browsers that need attention: %d of %d.", "ka": "ყურადღებას საჭიროებს ბრაუზერები: %d (სულ %d).", "ru": "Браузеры, которым нужно внимание: %d из %d."},
	"now_none":        {"en": "Guard has not found a browser for %s yet.", "ka": "%s: Guard-ს ბრაუზერი ჯერ არ უპოვია.", "ru": "%s: Guard пока не нашёл браузер."},
	"now_unsupported": {"en": "Guard found no browser it can protect for %s. It closes the ones it cannot filter.", "ka": "%s: Guard-მა ვერ იპოვა ბრაუზერი, რომლის დაცვაც შეუძლია. ბრაუზერებს, რომლებსაც ვერ ფილტრავს, ის ხურავს.", "ru": "%s: Guard не нашёл браузера, который может защитить. Браузеры, которые он не может фильтровать, он закрывает."},
	"now_child":       {"en": "Child mode", "ka": "ბავშვის რეჟიმი", "ru": "Режим ребёнка"},
	"now_parent":      {"en": "Parent mode · %d min left", "ka": "მშობლის რეჟიმი · დარჩა %d წთ", "ru": "Режим родителя · осталось %d мин"},
	"now_together":    {"en": "Together mode · %d min left", "ka": "რეჟიმი „ერთად“ · დარჩა %d წთ", "ru": "Режим «Вместе» · осталось %d мин"},
	"now_video":       {"en": "Watching one video together · %d min left", "ka": "ერთი ვიდეოს ერთად ყურება · დარჩა %d წთ", "ru": "Совместный просмотр одного видео · осталось %d мин"},
	"now_nohandoff": {
		"en": "Parent and Together modes are available only on Windows. Here Guard always stays in Child mode.",
		"ka": "მშობლის რეჟიმი და რეჟიმი „ერთად“ მხოლოდ Windows-ზეა ხელმისაწვდომი. აქ Guard ყოველთვის ბავშვის რეჟიმშია.",
		"ru": "Режим родителя и режим «Вместе» доступны только в Windows. Здесь Guard всегда в режиме ребёнка.",
	},
	"now_back": {"en": "Return to Child now", "ka": "ახლავე ბავშვის რეჟიმზე", "ru": "Включить режим ребёнка сейчас"},
	"now_video_idle": {
		"en": "You can watch together for up to 15 minutes. This mode ends after %d min without keyboard or mouse use. Your child’s typing and mouse use count too, so press Return to Child now before you walk away.",
		"ka": "ვიდეოს ერთად ყურება მაქსიმუმ 15 წუთით შეგიძლიათ. თუ %d წუთის განმავლობაში კლავიატურას ან მაუსს არავინ გამოიყენებს, ეს რეჟიმი დასრულდება. ბავშვის მოქმედებაც ითვლება, ამიტომ წასვლამდე დააჭირეთ „ახლავე ბავშვის რეჟიმზე“.",
		"ru": "Вместе можно смотреть видео до 15 минут. Режим завершится, если %d мин никто не пользуется клавиатурой или мышью. Действия ребёнка тоже учитываются, поэтому перед уходом нажмите «Включить режим ребёнка сейчас».",
	},
	"now_idle": {
		"en": "This mode ends after %d min without keyboard or mouse use, and after one hour at most. Your child’s typing and mouse use count too, so press Return to Child now before you walk away.",
		"ka": "ეს რეჟიმი მთავრდება, თუ %d წთ არავინ იყენებს კლავიატურას ან მაუსს, და გრძელდება არაუმეტეს ერთი საათისა. ბავშვის მიერ კლავიატურის ან მაუსის გამოყენებაც ითვლება, ამიტომ წასვლამდე დააჭირეთ „ახლავე ბავშვის რეჟიმზე“.",
		"ru": "Этот режим заканчивается, если %d мин никто не пользуется клавиатурой или мышью, и длится не больше часа. Действия ребёнка с клавиатурой и мышью тоже учитываются, поэтому перед уходом нажмите «Включить режим ребёнка сейчас».",
	},
	"now_left":     {"en": "Browsing: %s · Video: %s", "ka": "ინტერნეტი: %s · ვიდეო: %s", "ru": "Интернет: %s · Видео: %s"},
	"now_minleft":  {"en": "%d min left", "ka": "დარჩა %d წთ", "ru": "осталось %d мин"},
	"now_nolimit":  {"en": "no limit", "ka": "ლიმიტის გარეშე", "ru": "без ограничения"},
	"now_usedup":   {"en": "used up for today", "ka": "დღეისთვის ამოიწურა", "ru": "на сегодня исчерпано"},
	"now_bed_at":   {"en": "Bedtime starts at %s", "ka": "ძილის დრო იწყება %s-ზე", "ru": "Время сна начнётся в %s"},
	"now_hw_at":    {"en": "Homework time starts at %s", "ka": "საშინაო დავალების დრო იწყება %s-ზე", "ru": "Время для домашних заданий начнётся в %s"},
	"now_midnight": {"en": "Daily time starts again at midnight", "ka": "დღიური ლიმიტი შუაღამისას განახლდება", "ru": "Дневной лимит обновится в полночь"},
	"now_bed_on":   {"en": "Bedtime until %s", "ka": "ძილის დრო %s-მდე", "ru": "Время сна до %s"},
	"now_hw_on":    {"en": "Homework time until %s", "ka": "საშინაო დავალების დრო %s-მდე", "ru": "Время для домашних заданий до %s"},
	"now_reqs":     {"en": "Requests waiting: %d", "ka": "პასუხის მომლოდინე მოთხოვნები: %d", "ru": "Запросы ждут ответа: %d"},
	"now_noreqs":   {"en": "No requests waiting", "ka": "პასუხის მომლოდინე მოთხოვნა არ არის", "ru": "Запросов без ответа нет"},
	"now_fix":      {"en": "How to fix %s", "ka": "როგორ გამოვასწოროთ: %s", "ru": "Как исправить: %s"},
	"now_check":    {"en": "Check %s", "ka": "შეამოწმეთ: %s", "ru": "Проверить: %s"},
	"now_answer":   {"en": "Answer requests", "ka": "მოთხოვნებზე პასუხი", "ru": "Ответить на запросы"},
	"now_nothing":  {"en": "Nothing needs your attention right now.", "ka": "ახლა თქვენგან არაფერია საჭირო.", "ru": "Сейчас от вас ничего не требуется."},
	"now_recheck":  {"en": "Check again", "ka": "ხელახლა შემოწმება", "ru": "Проверить снова"},
	"now_recheck_note": {
		"en": "Check again looks for the browsers on this computer and reads their latest reports. It changes no settings.",
		"ka": "„ხელახლა შემოწმება“ ეძებს ბრაუზერებს ამ კომპიუტერზე და კითხულობს მათ ბოლო შეტყობინებებს. პარამეტრებს არ ცვლის.",
		"ru": "«Проверить снова» ищет браузеры на этом компьютере и читает их последние отчёты. Настройки не меняются.",
	},
	"now_checked":       {"en": "Guard looked again at %s.", "ka": "Guard-მა ხელახლა შეამოწმა %s-ზე.", "ru": "Guard проверил снова в %s."},
	"kind_ok":           {"en": "Working", "ka": "მუშაობს", "ru": "Работает"},
	"kind_outdated":     {"en": "Extension out of date", "ka": "გაფართოება მოძველებულია", "ru": "Расширение устарело"},
	"kind_mismatch":     {"en": "Extension newer than Guard", "ka": "გაფართოება Guard-ზე ახალია", "ru": "Расширение новее Guard"},
	"kind_unverified":   {"en": "Check protection", "ka": "შეამოწმეთ დაცვა", "ru": "Проверьте защиту"},
	"policy_incomplete": {"en": "Guard could not apply all browser settings. Protection may be incomplete.", "ka": "Guard-მა ბრაუზერის ყველა პარამეტრი ვერ დააყენა. დაცვა შეიძლება არასრული იყოს.", "ru": "Guard не удалось применить все настройки браузеров. Защита может быть неполной."},
	"fix_policy":        {"en": "Guard retries every five minutes. Wait five minutes and check again. If the warning stays, ask the computer administrator to check the browser policies.", "ka": "Guard ყოველ ხუთ წუთში ხელახლა ცდის. ხუთი წუთის შემდეგ კვლავ შეამოწმეთ. თუ გაფრთხილება დარჩა, კომპიუტერის ადმინისტრატორს სთხოვეთ ბრაუზერის წესების შემოწმება.", "ru": "Guard повторяет попытку каждые пять минут. Проверьте ещё раз через пять минут. Если предупреждение осталось, попросите администратора компьютера проверить политики браузера."},
	"kind_unknown":      {"en": "Version unknown", "ka": "ვერსია უცნობია", "ru": "Версия неизвестна"},
	"kind_missing":      {"en": "Extension not seen yet", "ka": "გაფართოება ჯერ არ გამოჩენილა", "ru": "Расширение ещё не выходило на связь"},
	"kind_stale":        {"en": "Not heard from in 15 minutes", "ka": "15 წუთია კავშირზე არ ყოფილა", "ru": "Нет связи больше 15 минут"},
	"kind_waiting":      {"en": "Waits for the next sign-in", "ka": "ელოდება შემდეგ შესვლას", "ru": "Ждёт следующего входа"},
	"kind_unsupported":  {"en": "Not supported · Guard closes it", "ka": "არ არის მხარდაჭერილი · Guard ხურავს", "ru": "Не поддерживается · Guard его закрывает"},
	"fix_quit":          {"en": "Quit %s completely: close all of its windows.", "ka": "მთლიანად დახურეთ %s: მისი ყველა ფანჯარა.", "ru": "Полностью закройте %s: все его окна."},
	"fix_reopen":        {"en": "Open %s again on your child’s account and leave it open for two minutes.", "ka": "ხელახლა გახსენით %s ბავშვის ანგარიშზე და ორი წუთით ღიად დატოვეთ.", "ru": "Снова откройте %s в учётной записи ребёнка и оставьте открытым на две минуты."},
	"fix_store":         {"en": "The browser fetches the newer extension from its store by itself. Sometimes this takes a few hours.", "ka": "ბრაუზერი გაფართოების ახალ ვერსიას თავისი მაღაზიიდან თავად ჩამოტვირთავს. ზოგჯერ ამას რამდენიმე საათი სჭირდება.", "ru": "Браузер сам загрузит новую версию расширения из своего магазина. Иногда это занимает несколько часов."},
	"fix_again":         {"en": "Then press Check again.", "ka": "შემდეგ დააჭირეთ „ხელახლა შემოწმებას“.", "ru": "Затем нажмите «Проверить снова»."},
	"fix_newer":         {"en": "The extension is newer than Guard on this computer. Guard updates itself: the update line at the end of this page says when it last checked.", "ka": "გაფართოება ამ კომპიუტერზე დაყენებულ Guard-ზე ახალია. Guard თავად ახლდება: გვერდის ბოლოს განახლების ხაზი აჩვენებს, როდის შეამოწმა ბოლოს.", "ru": "Расширение новее, чем Guard на этом компьютере. Guard обновляется сам: строка об обновлении внизу страницы показывает, когда он проверял последний раз."},
	"fix_dev":           {"en": "This Guard build has no version number to compare with. Install an official release of RaiseSteady Guard.", "ka": "Guard-ის ამ ვერსიას შესადარებელი ნომერი არ აქვს. დააყენეთ Guard-ის გამოშვებული ვერსია.", "ru": "У этой сборки Guard нет номера версии для сравнения. Установите выпущенную версию Guard."},
	"fix_open":          {"en": "Open %s on your child’s account.", "ka": "გახსენით %s ბავშვის ანგარიშზე.", "ru": "Откройте %s в учётной записи ребёнка."},
	"fix_menu":          {"en": "Look for RaiseSteady Guard in the browser’s extensions menu. If it is not there, open %s. If that page lists no policies, restart the computer.", "ka": "მოძებნეთ RaiseSteady Guard ბრაუზერის გაფართოებების მენიუში. თუ იქ არ არის, გახსენით %s. თუ ის გვერდი წესებს არ აჩვენებს, გადატვირთეთ კომპიუტერი.", "ru": "Найдите RaiseSteady Guard в меню расширений браузера. Если его там нет, откройте %s. Если на этой странице нет политик, перезагрузите компьютер."},
	"fix_wait2":         {"en": "Wait two minutes, then press Check again.", "ka": "დაელოდეთ ორ წუთს და დააჭირეთ „ხელახლა შემოწმებას“.", "ru": "Подождите две минуты и нажмите «Проверить снова»."},
	"fix_stale":         {"en": "This is normal when nobody is using %s. To check it, open it on your child’s account.", "ka": "ეს ჩვეულებრივია, როცა %s-ით არავინ სარგებლობს. შესამოწმებლად გახსენით ის ბავშვის ანგარიშზე.", "ru": "Это нормально, если %s никто не пользуется. Чтобы проверить, откройте его в учётной записи ребёнка."},
	"fix_wait":          {"en": "Guard’s settings reach %s when your child next signs in to the computer.", "ka": "Guard-ის პარამეტრები %s-ში ამოქმედდება, როცა ბავშვი კომპიუტერში შემდეგ ჯერზე შევა.", "ru": "Настройки Guard начнут действовать в %s при следующем входе ребёнка в систему."},
	"fix_signout":       {"en": "Have your child sign out and sign in again, then open %s.", "ka": "სთხოვეთ ბავშვს, გამოვიდეს სისტემიდან, ხელახლა შევიდეს და გახსნას %s.", "ru": "Попросите ребёнка выйти из системы, войти снова и открыть %s."},
	"fix_closed":        {"en": "Guard closes %s on your child’s account because it cannot filter it.", "ka": "Guard ბავშვის ანგარიშზე ხურავს %s-ს, რადგან მისი ფილტრაცია არ შეუძლია.", "ru": "Guard закрывает %s в учётной записи ребёнка, потому что не может его фильтровать."},
	"fix_remove":        {"en": "Uninstall %s to clear this notice. If you keep it, Guard keeps closing it on your child’s account.", "ka": "ამ შეტყობინების მოსაშორებლად წაშალეთ %s. თუ დატოვებთ, Guard მას ბავშვის ანგარიშზე კვლავ დახურავს.", "ru": "Чтобы убрать это предупреждение, удалите %s. Если его оставить, Guard и дальше будет закрывать его в учётной записи ребёнка."},
}
