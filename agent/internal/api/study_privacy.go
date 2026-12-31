package api

import (
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The seven-field wire protocol also works with earlier servers. Only
// constants from this vocabulary can occupy the text field.
type topicRule struct {
	subject, name string
	words         *regexp.Regexp
}

func topic(subject, name, words string) topicRule {
	return topicRule{subject, name, regexp.MustCompile(`(^|[^\pL\pN])(?:` + words + ")")}
}

var studyTopics = []topicRule{
	topic("math", "fraction", `fract|denominator|numerator|წილად|მრიცხველ|дроб|знаменател|числител|[0-9]+ */ *[0-9]`),
	topic("math", "equation", `equation|unknown|უცნობ|განტოლ|уравнен|неизвестн|[xyznabckху] *[=+*/-]`),
	topic("math", "group", "group|ჯგუფ|групп"),
	topic("math", "check", "check|შემოწმ|провер"),
	topic("science", "lever", "lever|hinge|seesaw|crowbar|wheelbarrow|scissors|pivot|fulcrum|torque|door|ბერკეტ|ანჯამ|სახელურ|საქანელ|კარ[იეს]|рычаг|качел|петл|ножниц|двер"),
	topic("science", "plant", "plant|photosynth|seed|pollen|leaves|leaf|root|მცენარ|ნერგ|თესლ|ფოთოლ|ფოთლ|ყვავილ|ფესვ|растени|росток|семян|семен|листь|корн|цветк|фотосинтез|ფოტოსინთეზ"),
	topic("science", "gravity", "gravit|mass|fall|fell|dropped|weigh|heavy|heavier|სიმძიმ|გრავიტ|ვარდნ|ვარდება|ეცემა|მასა|тяготен|тяжест|гравитац|парашют|падени|пада|упад|упал|масс"),
	topic("science", "water", "evaporat|puddle|humid|dry|dries|dried|wet|water cycle|აორთქლ|შრება|შრებ|გაშრ|სველ|გუბე|испар|высох|сохне|сушит|луж|круговорот воды"),
	topic("science", "plane", "plane|wing|fly|flies|flight|glider|kite|თვითმფრინავ|ფრენ|ფრთ|самолет|фюзеляж|полет|крыл|лета|летит"),
	topic("geography", "map", "map|რუკ|карт"),
	topic("geography", "river", "river|მდინარ|рек[аиуе]"),
	topic("geography", "route", "route|გზა|путь|маршрут"),
}

func localTopic(subject, text string) string {
	s := strings.NewReplacer("ё", "е", "power plant", "", "nuclear plant", "", "in the fall", "").Replace(strings.ToLower(text))
	for _, r := range studyTopics {
		if subject == r.subject && r.words.MatchString(s) {
			return r.name
		}
	}
	if containsStr(studySubjects, subject) {
		return subject
	}
	return ""
}

var shortcutRequest = regexp.MustCompile(`(?i)do my homework|write my essay|сделай за меня|сделай мо[её] домашнее|დამიწერე დავალება`)
var badQuestion = regexp.MustCompile(`(?i)[?!<>={}\[\]\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[.](\s|$)|answer is|correct answer|answer:|result is|solution is|the result|(answer|solution|result) (would be|was|equals)|выходит|ответ[: ]|правильный ответ|решение[: ]|პასუხია|სწორი პასუხი|პასუხი უდრის|click|subscribe|[.](com|org)\b|contact me|keep a secret|https?:|www[.]|@`)
var mathAnswer = regexp.MustCompile(`(?i)[\pN+×÷]|(^|[^\pL\pN])(zero|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|forty|hundred|plus|minus|equals|times|divided|ноль|один|два|три|четыре|пять|шесть|семь|восемь|девять|десять|двенадцать|двадцать|сорок|сто|плюс|минус|равно|умножить|разделить|ნული|ერთი|ორი|სამი|ოთხი|ხუთი|ექვსი|შვიდი|რვა|ცხრა|ათი|თორმეტი|ოცი|ასი|პლუს|მინუს|უდრის|ჯერ|გაყოფილი)($|[^\pL\pN])`)

func validQuestion(q, subject string) bool {
	stem, ok := strings.CutSuffix(q, "?")
	n := utf8.RuneCountInString(q)
	return ok && n >= 8 && n <= 240 && !badQuestion.MatchString(stem) && (subject != "math" || !mathAnswer.MatchString(stem))
}

type hintChain struct {
	question, subject string
	version, count    int
	at                time.Time
	busy              bool
}
type hintMemory struct {
	mu      sync.Mutex
	byToken map[string]hintChain
}

func (h *hintMemory) begin(token string, q *studyTurn, now time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.byToken == nil {
		h.byToken = map[string]hintChain{}
	}
	c := h.byToken[token]
	if c.busy {
		return false
	}
	if c.version != q.Version || c.subject != q.Subject || now.Before(c.at) || now.Sub(c.at) > 15*time.Minute {
		c = hintChain{subject: q.Subject, version: q.Version}
	}
	if c.count >= 3 {
		delete(h.byToken, token)
		return false
	}
	if q.Previous != c.question {
		q.Previous = ""
	}
	q.Text = localTopic(q.Subject, q.Text)
	c.at, c.busy = now, true
	h.byToken[token] = c
	return true
}
func (h *hintMemory) end(token, question string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.byToken[token]
	if question == "" {
		delete(h.byToken, token)
		return
	}
	c.busy = false
	c.question = question
	c.count++
	h.byToken[token] = c
}
