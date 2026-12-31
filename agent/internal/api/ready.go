package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// "Check this computer before subscribing" (P2-416). Every line comes from something this
// computer can show: browser check-ins, practice that ran here this week, the profile's age,
// the parent's permission and the pass signature. A tick appears only for those. Only
// "Ask RaiseSteady now" uses the network, and only when the parent presses it: it sends the
// computer code and pass alone, the same request that comes before every online question.
// No lesson, profile or child data goes with it.

type readyRow struct {
	Label, Text  string
	State        string // done, todo or info
	Action, Href string // the next step, when one is needed
	External     bool   // the family account page opens in a new tab
}

type readyView struct {
	Verdict string
	Rows    []readyRow
	Family  bool // cost, what is sent, how to stop and how to cancel: family builds, ages 13 to 17
	Ask     bool // offer "Ask RaiseSteady now"
	Open    bool
}

// readyChecks keeps RaiseSteady's last answer in memory for ten minutes, tied to the pass it
// was about. A link or a reload cannot show a confirmation that did not happen.
type readyChecks struct {
	mu     sync.Mutex
	at     time.Time
	status int // 204 confirmed, 403 refused, 429 too many requests, 5xx not ready, 0 not reached, else not understood
	pass   [32]byte
}

const readyFresh = 10 * time.Minute

func (c *readyChecks) note(pass string, status int, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at, c.status, c.pass = now, status, sha256.Sum256([]byte(pass))
}

func (c *readyChecks) last(pass string, now time.Time) (time.Time, int, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.at.IsZero() || now.Before(c.at) || now.Sub(c.at) > readyFresh || c.pass != sha256.Sum256([]byte(pass)) {
		return time.Time{}, 0, false
	}
	return c.at, c.status, true
}

// permissionStatus asks RaiseSteady about the computer code and pass alone. It returns the
// HTTP status, or 0 when RaiseSteady could not be reached. No retries and no redirects.
func permissionStatus(ctx context.Context, c core.Config) int {
	body, _ := json.Marshal(map[string]string{"code": deviceCode(c.InstallID), "pass": c.TutorPass})
	req, err := http.NewRequestWithContext(ctx, "POST", TutorAccountURL+"permission", bytes.NewReader(body))
	if err != nil {
		return 0
	}
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Timeout: 6 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return 0
	}
	defer res.Body.Close()
	return res.StatusCode
}

func (s *Server) fillReady(d *pageData, cfg core.Config, i int, lang string) {
	a := cfg.Accounts[i]
	if !d.Tutor.Visible || cfg.SetupPending || tutorBands[a.Band] == "" {
		return
	}
	now := s.now()
	v := &readyView{Open: d.MsgSec == "ready"}
	todo := 0
	add := func(row readyRow) {
		if row.State == "todo" {
			todo++
		}
		v.Rows = append(v.Rows, row)
	}

	row := readyRow{Label: T(lang, "ready_browsers_l"), State: "done", Text: T(lang, "ready_browsers_ok")}
	if d.Now == nil || !d.Now.AllClear {
		row.State, row.Text, row.Action, row.Href = "todo", T(lang, "ready_browsers_fix"), T(lang, "tutorBrowser"), "#browsers-h"
		if d.Now != nil {
			row.Text = d.Now.Status
		}
	}
	add(row)

	rounds := d.Tutor.Used
	for _, r := range d.Tutor.Rows {
		rounds += r.Guided + r.Checks
	}
	row = readyRow{Label: T(lang, "ready_practice_l")}
	switch {
	case !a.TutorEnabled:
		row.State, row.Text = "todo", T(lang, "ready_practice_off")
	case rounds == 0:
		row.State, row.Text, row.Action = "todo", T(lang, "ready_practice_new"), T(lang, "tutorTry")
	default:
		row.State, row.Text = "done", tf(lang, "ready_practice_ok", rounds)
	}
	add(row)

	switch {
	case !teen(a.Band):
		v.Verdict = tf(lang, "ready_young", d.AccountName)
		d.Ready = v
		return
	case !remoteConfigured():
		v.Verdict = T(lang, "ready_free")
		d.Ready = v
		return
	}
	v.Family = true

	row = readyRow{Label: T(lang, "ready_online_l")}
	switch {
	case !a.StudyEnabled:
		row.State, row.Text = "todo", tf(lang, "ready_online_study", T(lang, "studyEnable"))
	case !a.StudyOnline:
		row.State, row.Text = "todo", T(lang, "ready_online_ask")
	default:
		row.State, row.Text = "done", T(lang, "ready_online_ok")
	}
	add(row)

	until, valid := passExpiry(cfg, now)
	row = readyRow{Label: T(lang, "ready_pass_l"), Action: T(lang, "tutorAccount"), Href: d.Tutor.AccountURL, External: true}
	switch {
	case cfg.TutorPass == "":
		row.State, row.Text = "todo", tf(lang, "ready_pass_none", d.Tutor.Code)
		valid = false
	case !valid:
		row.State, row.Text = "todo", T(lang, "ready_pass_bad")
	default:
		key := "ready_pass_paid"
		if strings.HasPrefix(cfg.TutorPass, "T.") {
			key = "ready_pass_trial"
		}
		row = readyRow{Label: row.Label, State: "done", Text: tf(lang, key, until.Format("2006-01-02"))}
	}
	add(row)

	if a.StudyEnabled {
		text := tf(lang, "ready_today", d.Tutor.Used, d.Tutor.Limit)
		if valid { // with a pass, this profile's own limit and the family's shared one are the same number
			text += " " + tf(lang, "ready_shared", d.Tutor.Limit)
		}
		add(readyRow{Label: T(lang, "studyToday"), State: "info", Text: text})
	}

	confirmed, asked := false, false
	if valid {
		v.Ask = true
		row = readyRow{Label: T(lang, "ready_check_l"), State: "todo", Text: T(lang, "ready_check_new")}
		if at, status, ok := s.checks.last(cfg.TutorPass, now); ok {
			asked = true
			when := at.Format("15:04")
			// Every answer names the next step. The number itself means nothing to a parent.
			switch {
			case status == http.StatusNoContent:
				row.State, row.Text, confirmed = "done", tf(lang, "ready_check_yes", when), true
			case status == http.StatusForbidden:
				row.Text, row.Action, row.Href, row.External = tf(lang, "ready_check_no", when), T(lang, "tutorAccount"), d.Tutor.AccountURL, true
			case status == http.StatusTooManyRequests:
				row.Text = tf(lang, "ready_check_wait", when)
			case status >= 500:
				row.Text = tf(lang, "ready_check_busy", when)
			case status == 0:
				row.Text = tf(lang, "ready_check_off", when)
			default:
				row.Text = tf(lang, "ready_check_odd", when)
			}
		}
		add(row)
	}

	switch {
	case todo == 0 && confirmed:
		v.Verdict = tf(lang, "ready_yes", d.AccountName)
	case todo == 1 && valid && !asked:
		// Only the question to RaiseSteady is left. A refusal or an outage reads as not ready.
		v.Verdict = tf(lang, "ready_local", d.AccountName)
	default:
		v.Verdict = tf(lang, "ready_not", d.AccountName)
	}
	d.Ready = v
}

// handleReadyCheck asks RaiseSteady once, when the parent presses "Ask RaiseSteady now".
// Free builds, younger profiles and passes this computer rejects never reach the network.
func (s *Server) handleReadyCheck(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	cfg := s.Config()
	i := formAccount(r, cfg)
	if i < 0 || cfg.SetupPending || !remoteConfigured() || !teen(cfg.Accounts[i].Band) {
		s.redirect(w, r, lang, "err", "bad_input")
		return
	}
	a := strconv.Itoa(i)
	if _, ok := passExpiry(cfg, s.now()); !ok || cfg.TutorPass == "" {
		s.redirect(w, r, lang, "err", "passInvalid", "a", a, "sec", "ready")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	status := permissionStatus(ctx, cfg)
	if status == http.StatusNoContent {
		s.rest.end() // the service answers again: the next question need not wait
	}
	s.checks.note(cfg.TutorPass, status, s.now())
	s.redirect(w, r, lang, "", "", "a", a, "sec", "ready")
}

func init() {
	for k, v := range readyStrs {
		strs[k] = v
	}
}

// readyStrs are the strings of "Check this computer before subscribing" (P2-416). The prices and
// allowances match guard-ai/family.mjs (checkPrice: USD 7 monthly; trial 30 days, 10 a day; paid
// 30 a day; five computers). Every key has en, ka and ru.
var readyStrs = map[string]map[string]string{
	"ready_h":            {"en": "Check this computer before subscribing", "ka": "შეამოწმეთ ეს კომპიუტერი გამოწერამდე", "ru": "Проверьте этот компьютер до подписки"},
	"ready_done":         {"en": "Done", "ka": "მზადაა", "ru": "Готово"},
	"ready_todo":         {"en": "To do", "ka": "გასაკეთებელია", "ru": "Нужно сделать"},
	"ready_young":        {"en": "%s practises on this computer only. Online hints are for ages 13–17, and nothing from practice is sent.", "ka": "%s ვარჯიშობს მხოლოდ ამ კომპიუტერზე. ონლაინ მინიშნებები 13–17 წლისთვისაა, ვარჯიშიდან კი არაფერი იგზავნება.", "ru": "%s занимается только на этом компьютере. Онлайн-подсказки — для 13–17 лет, из упражнений ничего не отправляется."},
	"ready_free":         {"en": "Online hints are not part of this copy of Guard, so a subscription would not add them on this computer. Free practice needs no account.", "ka": "Guard-ის ამ ვერსიაში ონლაინ მინიშნებები არ არის, ამიტომ გამოწერა მათ ამ კომპიუტერზე ვერ დაამატებს. უფასო ვარჯიშს ანგარიში არ სჭირდება.", "ru": "В этой копии Guard нет онлайн-подсказок, поэтому подписка не добавит их на этом компьютере. Бесплатным упражнениям аккаунт не нужен."},
	"ready_not":          {"en": "Online hints are not ready for %s yet. Do the steps marked “To do” in order.", "ka": "„%s“ პროფილისთვის ონლაინ მინიშნებები ჯერ მზად არ არის. რიგრიგობით შეასრულეთ „გასაკეთებელია“ ნიშნით მონიშნული ნაბიჯები.", "ru": "Онлайн-подсказки для профиля «%s» пока не готовы. Выполните по порядку шаги с пометкой «Нужно сделать»."},
	"ready_local":        {"en": "Everything on this computer is ready for %s. RaiseSteady still checks the pass before each question. Ask now to be sure.", "ka": "„%s“ პროფილისთვის ამ კომპიუტერზე ყველაფერი მზადაა. RaiseSteady ყოველი კითხვის წინ მაინც ამოწმებს კოდს. დარწმუნებისთვის ახლავე ჰკითხეთ.", "ru": "На этом компьютере всё готово для профиля «%s». RaiseSteady всё равно проверяет код перед каждым вопросом. Чтобы убедиться, спросите сейчас."},
	"ready_yes":          {"en": "Online hints are ready for %s on this computer.", "ka": "„%s“ პროფილისთვის ონლაინ მინიშნებები ამ კომპიუტერზე მზადაა.", "ru": "Онлайн-подсказки для профиля «%s» на этом компьютере готовы."},
	"ready_browsers_l":   {"en": "Guard in the browsers", "ka": "Guard ბრაუზერებში", "ru": "Guard в браузерах"},
	"ready_browsers_ok":  {"en": "Every browser found for this profile runs this Guard version and has checked in.", "ka": "ამ პროფილის ყველა ნაპოვნი ბრაუზერი Guard-ის ამავე ვერსიას იყენებს და კავშირზე გამოვიდა.", "ru": "Все найденные браузеры этого профиля работают с этой версией Guard и вышли на связь."},
	"ready_browsers_fix": {"en": "No browser has checked in for this profile yet.", "ka": "ამ პროფილისთვის ჯერ არცერთი ბრაუზერი არ გამოსულა კავშირზე.", "ru": "Ни один браузер этого профиля ещё не вышел на связь."},
	"ready_practice_l":   {"en": "Free practice here", "ka": "უფასო ვარჯიში აქ", "ru": "Бесплатные упражнения здесь"},
	"ready_practice_off": {"en": "Off for this profile. Turn it on below.", "ka": "ამ პროფილისთვის გამორთულია. ჩართეთ ქვემოთ.", "ru": "Для этого профиля выключено. Включите ниже."},
	"ready_practice_new": {"en": "Not tried on this computer this week. Try one round before you subscribe.", "ka": "ამ კვირაში ამ კომპიუტერზე ჯერ არ უცდიათ. გამოწერამდე სცადეთ ერთი რაუნდი.", "ru": "На этой неделе на этом компьютере ещё не пробовали. До подписки попробуйте один раунд."},
	"ready_practice_ok":  {"en": "Worked on this computer this week. Practice rounds: %d.", "ka": "ამ კვირაში ამ კომპიუტერზე იმუშავა. ვარჯიშები: %d.", "ru": "На этой неделе упражнения на этом компьютере работали. Раундов: %d."},
	"ready_online_l":     {"en": "Online hints", "ka": "ონლაინ მინიშნებები", "ru": "Онлайн-подсказки"},
	"ready_online_study": {"en": "Off. First tick “%s” below.", "ka": "გამორთულია. ჯერ მონიშნეთ „%s“ ქვემოთ.", "ru": "Выключено. Сначала отметьте «%s» ниже."},
	"ready_online_ask":   {"en": "Not allowed yet. Tick “Allow online hints for this teen” below only if you agree to what is sent.", "ka": "ჯერ დაშვებული არ არის. ქვემოთ მონიშნეთ „მოზარდს ვრთავ ონლაინ მინიშნებებს“ მხოლოდ იმ შემთხვევაში, თუ თანახმა ხართ, რომ ეს მონაცემები გაიგზავნოს.", "ru": "Пока не разрешено. Отметьте ниже «Разрешаю подростку подсказки онлайн», только если согласны с тем, что отправляется."},
	"ready_online_ok":    {"en": "On for this teen.", "ka": "ამ მოზარდისთვის ჩართულია.", "ru": "Для этого подростка включены."},
	"ready_pass_l":       {"en": "Family pass", "ka": "ოჯახის კოდი", "ru": "Семейный код"},
	"ready_pass_none":    {"en": "None yet. On the family account page, start the free trial (no card), enter the computer code %s, then paste the pass below.", "ka": "ჯერ არ არის. ოჯახის ანგარიშის გვერდზე დაიწყეთ უფასო საცდელი პერიოდი (ბარათის გარეშე), შეიყვანეთ კომპიუტერის კოდი %s და მიღებული კოდი ქვემოთ ჩასვით.", "ru": "Пока нет. На странице семейного аккаунта начните бесплатный пробный период (без карты), введите код компьютера %s и вставьте полученный код ниже."},
	"ready_pass_bad":     {"en": "This pass has expired or was made for another computer. Get a new one on the family account page.", "ka": "ამ კოდს ვადა გაუვიდა ან სხვა კომპიუტერისთვისაა შექმნილი. ახალი აიღეთ ოჯახის ანგარიშის გვერდზე.", "ru": "Срок этого кода истёк, или он выдан для другого компьютера. Получите новый на странице семейного аккаунта."},
	"ready_pass_trial":   {"en": "Free trial pass for this computer, valid until %s.", "ka": "უფასო საცდელი კოდი ამ კომპიუტერისთვის, მოქმედებს %s-მდე.", "ru": "Пробный код для этого компьютера, действует до %s."},
	"ready_pass_paid":    {"en": "Family plan pass for this computer, valid until %s.", "ka": "ოჯახის გეგმის კოდი ამ კომპიუტერისთვის, მოქმედებს %s-მდე.", "ru": "Код семейного плана для этого компьютера, действует до %s."},
	"ready_today":        {"en": "%d of %d for this profile on this computer.", "ka": "%d / %d — ამ პროფილისთვის ამ კომპიუტერზე.", "ru": "%d из %d для этого профиля на этом компьютере."},
	"ready_shared":       {"en": "All the family’s computers together have %d online questions a day. The family account page shows how many are used today.", "ka": "ოჯახის ყველა კომპიუტერს ერთად დღეში %d ონლაინ კითხვა აქვს. დღეს რამდენია გამოყენებული, ოჯახის ანგარიშის გვერდზე ჩანს.", "ru": "На все компьютеры семьи вместе приходится %d онлайн-вопросов в день. Сколько уже использовано сегодня, видно на странице семейного аккаунта."},
	"ready_check_l":      {"en": "RaiseSteady", "ka": "RaiseSteady", "ru": "RaiseSteady"},
	"ready_check_new":    {"en": "Not asked yet. The button below sends only the computer code and pass.", "ka": "ჯერ არ გიკითხავთ. ქვემოთ მოცემული ღილაკი აგზავნის მხოლოდ კომპიუტერის კოდს და ოჯახის კოდს.", "ru": "Ещё не спрашивали. Кнопка ниже отправляет только код компьютера и семейный код."},
	"ready_check_yes":    {"en": "Confirmed this computer at %s.", "ka": "RaiseSteady-მ ეს კომპიუტერი დაადასტურა %s-ზე.", "ru": "RaiseSteady подтвердил этот компьютер в %s."},
	"ready_check_no":     {"en": "Did not confirm this computer at %s. The pass may be disconnected, the trial or payment may have ended, or today’s shared questions may be used up. Check the family account page.", "ka": "%s-ზე ეს კომპიუტერი არ დაადასტურა. შესაძლოა კოდი გათიშულია, საცდელ პერიოდს ან გადახდას ვადა გაუვიდა, ან დღევანდელი საერთო კითხვები ამოიწურა. შეამოწმეთ ოჯახის ანგარიშის გვერდი.", "ru": "Не подтвердил этот компьютер в %s. Возможно, код отключён, пробный период или оплата закончились, или общие вопросы на сегодня израсходованы. Проверьте страницу семейного аккаунта."},
	"ready_check_busy":   {"en": "At %s the online hint service was not ready. Try again later.", "ka": "%s-ზე ონლაინ მინიშნებების სერვისი მზად არ იყო. სცადეთ მოგვიანებით.", "ru": "В %s сервис онлайн-подсказок был не готов. Попробуйте позже."},
	"ready_check_off":    {"en": "At %s Guard could not reach RaiseSteady. Check the internet connection, then ask again.", "ka": "%s-ზე Guard-მა RaiseSteady-სთან დაკავშირება ვერ შეძლო. შეამოწმეთ ინტერნეტი და კვლავ ჰკითხეთ.", "ru": "В %s Guard не смог связаться с RaiseSteady. Проверьте подключение к интернету и спросите снова."},
	"ready_check_wait":   {"en": "At %s too many requests came from this internet connection. Wait a minute, then ask again.", "ka": "%s-ზე ამ ინტერნეტკავშირიდან ძალიან ბევრი მოთხოვნა მოვიდა. დაელოდეთ ერთ წუთს და კვლავ ჰკითხეთ.", "ru": "В %s с этого интернет-подключения пришло слишком много запросов. Подождите минуту и спросите снова."},
	"ready_check_odd":    {"en": "At %s RaiseSteady answered in a way this Guard does not understand. Guard updates itself: the update line at the end of this page says when it last checked. Ask again after the next update.", "ka": "%s-ზე RaiseSteady-მ ისეთი პასუხი დააბრუნა, რომელიც Guard-ის ამ ვერსიას არ ესმის. Guard თავად ახლდება: გვერდის ბოლოს განახლების ხაზი აჩვენებს, როდის შეამოწმა ბოლოს. კვლავ ჰკითხეთ მომდევნო განახლების მერე.", "ru": "В %s RaiseSteady дал ответ, который эта версия Guard не понимает. Guard обновляется сам: строка об обновлении внизу страницы показывает, когда он проверял последний раз. Спросите снова после следующего обновления."},
	"ready_ask":          {"en": "Ask RaiseSteady now", "ka": "ახლავე ჰკითხეთ RaiseSteady-ს", "ru": "Спросить RaiseSteady сейчас"},
	"ready_fallback":     {"en": "If online hints are unavailable, hints and practice on this computer carry on. After a failed connection Guard waits two minutes before it sends another question.", "ka": "თუ ონლაინ მინიშნებები მიუწვდომელია, მინიშნებები და ვარჯიში ამ კომპიუტერზე გრძელდება. წარუმატებელი კავშირის შემდეგ Guard ახალი კითხვის გაგზავნამდე ორ წუთს იცდის.", "ru": "Если онлайн-подсказки недоступны, подсказки и упражнения на этом компьютере продолжаются. После неудачного соединения Guard ждёт две минуты, прежде чем отправить новый вопрос."},
	"ready_cost_l":       {"en": "Cost", "ka": "ფასი", "ru": "Стоимость"},
	"ready_cost":         {"en": "Guard, reports, recovery and practice on this computer stay free. The 30-day trial needs no card, ends automatically and includes 10 shared online questions a day. The optional family plan costs USD 7 a month for up to five computers and 30 shared online questions a day. Payment starts when you subscribe, even during the trial, and renews monthly until cancelled.", "ka": "Guard, ანგარიშები, აღდგენა და ამ კომპიუტერზე ვარჯიში უფასოა. 30-დღიანი საცდელი პერიოდი ბარათს არ საჭიროებს და ავტომატურად სრულდება. ოჯახს დღეში 10 ონლაინ შეკითხვა აქვს. სურვილის შემთხვევაში შეგიძლიათ აირჩიოთ საოჯახო გეგმა თვეში 7 აშშ დოლარად. გეგმა მოიცავს მაქსიმუმ ხუთ კომპიუტერს და დღეში 30 ონლაინ შეკითხვას მთელი ოჯახისთვის. თანხა გამოწერისთანავე ჩამოგეჭრებათ, საცდელ პერიოდშიც კი, შემდეგ კი ყოველთვიურად, სანამ გამოწერას არ გააუქმებთ.", "ru": "Guard, отчёты, восстановление и упражнения на этом компьютере остаются бесплатными. Пробный период длится 30 дней, не требует карты и заканчивается автоматически. На всю семью доступно 10 онлайн-вопросов в день. По желанию можно оформить семейную подписку за 7 долларов США в месяц. К ней можно подключить до пяти компьютеров. В подписку входит 30 онлайн-вопросов в день на всю семью. Первое списание происходит при оформлении подписки, даже во время пробного периода, затем ежемесячно до отмены."},
	"ready_sent_l":       {"en": "What is sent", "ka": "რა იგზავნება", "ru": "Что отправляется"},
	"ready_sent":         {"en": "For a teen you allow, online hints send the computer code and pass, age group, subject, language, a preset topic label and, when verified, the previous hint. The typed question, browsing reports and practice results stay on this computer.", "ka": "თუ მოზარდს ონლაინ მინიშნებების გამოყენების უფლებას მისცემთ, გაიგზავნება კომპიუტერის კოდი და წვდომის კოდი, ასაკობრივი ჯგუფი, საგანი, ენა, წინასწარ განსაზღვრული თემის დასახელება და წინა მინიშნება, თუ ის გადამოწმებულია. აკრეფილი შეკითხვა, დათვალიერების ანგარიშები და ვარჯიშის შედეგები ამ კომპიუტერზე რჩება.", "ru": "С вашего разрешения для онлайн-подсказки подростку передаются код компьютера и код доступа, возрастная группа, предмет, язык, название темы из готового списка и предыдущая подсказка, если она прошла проверку. Текст вопроса, отчёты о посещениях и результаты упражнений остаются на этом компьютере."},
	"ready_end_l":        {"en": "When the pass ends", "ka": "როცა კოდს ვადა გაუვა", "ru": "Когда закончится срок кода"},
	"ready_end":          {"en": "online hints stop by themselves. Protection, reports and practice on this computer carry on.", "ka": "ონლაინ მინიშნებები თავისით ჩერდება. დაცვა, ანგარიშები და ვარჯიში ამ კომპიუტერზე გრძელდება.", "ru": "онлайн-подсказки прекратятся сами. Защита, отчёты и упражнения на этом компьютере продолжатся."},
	"ready_renew_l":      {"en": "To renew", "ka": "განსაახლებლად", "ru": "Как продлить"},
	"ready_renew":        {"en": "after each monthly payment, enter the same computer code on the family account page, get a new pass and paste it below. It takes no extra place.", "ka": "ყოველთვიური გადახდის შემდეგ ოჯახის ანგარიშის გვერდზე შეიყვანეთ იგივე კომპიუტერის კოდი, აიღეთ ახალი ოჯახის კოდი და ჩასვით ქვემოთ. დამატებით ადგილს არ იკავებს.", "ru": "после каждого ежемесячного платежа введите на странице семейного аккаунта тот же код компьютера, получите новый семейный код и вставьте его ниже. Дополнительного места он не займёт."},
	"ready_off_l":        {"en": "To turn off online hints", "ka": "ონლაინ მინიშნებების გამოსართავად", "ru": "Как выключить онлайн-подсказки"},
	"ready_off":          {"en": "untick them below and save. Guard stops sending this teen’s questions straight away. Practice stays on, and payment does not change.", "ka": "მოხსენით მონიშვნა ქვემოთ და შეინახეთ. Guard მაშინვე წყვეტს ამ მოზარდის კითხვების გაგზავნას. ვარჯიში ჩართული რჩება, გადახდა კი არ იცვლება.", "ru": "снимите отметку ниже и сохраните. Guard сразу перестанет отправлять вопросы этого подростка. Упражнения останутся, оплата не изменится."},
	"ready_cut_l":        {"en": "To disconnect every computer", "ka": "ყველა კომპიუტერის გასათიშად", "ru": "Как отключить все компьютеры"},
	"ready_cut":          {"en": "press “Disconnect online help on all computers” on the family account page. Every pass stops working for good. Payment goes on, and a computer’s place is free again only when its pass would have ended.", "ka": "ოჯახის ანგარიშის გვერდზე დააჭირეთ „Disconnect online help on all computers“. ყველა კოდი სამუდამოდ წყვეტს მუშაობას. გადახდა გრძელდება, კომპიუტერის ადგილი კი მხოლოდ მაშინ თავისუფლდება, როცა მის კოდს ვადა გაუვიდოდა.", "ru": "нажмите «Disconnect online help on all computers» на странице семейного аккаунта. Все коды навсегда перестанут работать. Оплата продолжится, а место компьютера освободится только тогда, когда закончился бы срок его кода."},
	"ready_cancel_l":     {"en": "To cancel payment", "ka": "გადახდის გასაუქმებლად", "ru": "Как отменить оплату"},
	"ready_cancel":       {"en": "press “Manage or cancel with Stripe” on the family account page. Stripe then shows when the plan ends. The free trial needs no cancelling.", "ka": "ოჯახის ანგარიშის გვერდზე დააჭირეთ „Manage or cancel with Stripe“. შემდეგ Stripe აჩვენებს, როდის სრულდება გეგმა. უფასო საცდელი პერიოდის გაუქმება საჭირო არ არის.", "ru": "нажмите «Manage or cancel with Stripe» на странице семейного аккаунта. Затем Stripe покажет, когда закончится план. Пробный период отменять не нужно."},
}
