package api

import (
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// One page allowed once (P2-418, G11). A school page on a blocked site should not need the whole site. The
// block page sends the site, the page's path (which the parent sees) and an opaque reference made by the
// extension; only the extension keeps the full address, and only in the browser's memory. If the parent allows
// the page once, the extension opens exactly that address, once, in the tab that asked: other pages of the site,
// other tabs and other sites stay blocked. Leaving the page, closing the tab, the end of the time (at most one
// hour, never past midnight), "End now", a pause, bedtime, homework time or the day's limit end the visit.
// The pass lives in memory only, like the page request it answers: a restart ends it early, never late.

// maxPagePasses bounds the passes one profile holds; the oldest goes first.
const maxPagePasses = 20

var (
	pageRefPattern  = regexp.MustCompile(`^[0-9a-f]{32}$`)
	pagePathPattern = regexp.MustCompile(`^/[\x21-\x7e]{1,199}$`)
)

// pageAsk is the page in a child's request: the path the parent sees and the extension's reference to the
// full address. A query or fragment never comes here.
type pageAsk struct {
	Ref  string `json:"ref"`
	Path string `json:"path"`
}

func (p *pageAsk) valid() bool {
	return p != nil && pageRefPattern.MatchString(p.Ref) && pagePathPattern.MatchString(p.Path) && !strings.ContainsAny(p.Path, "?#")
}

type pagePass struct {
	Ref, Domain, Path string
	Until             time.Time
	Used              bool // opened once: a second tab, a saved answer or a repeat cannot open it again
}

type pagePasses struct {
	mu sync.Mutex
	m  map[string][]pagePass // account SID → passes, oldest first
}

// issue starts a pass; an older pass for the same page or reference is replaced.
func (p *pagePasses) issue(sid string, pass pagePass) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.m == nil {
		p.m = map[string][]pagePass{}
	}
	keep := make([]pagePass, 0, len(p.m[sid])+1)
	for _, x := range p.m[sid] {
		if x.Ref != pass.Ref && !(x.Domain == pass.Domain && x.Path == pass.Path) {
			keep = append(keep, x)
		}
	}
	keep = append(keep, pass)
	if len(keep) > maxPagePasses {
		keep = keep[len(keep)-maxPagePasses:]
	}
	p.m[sid] = keep
}

// prune forgets passes whose time is over and returns a copy of the rest; it must run under mu.
func (p *pagePasses) prune(sid string, now time.Time) []pagePass {
	keep := p.m[sid][:0:0]
	for _, x := range p.m[sid] {
		if now.Before(x.Until) {
			keep = append(keep, x)
		}
	}
	if len(keep) == 0 {
		delete(p.m, sid)
		return nil
	}
	p.m[sid] = keep
	return append([]pagePass(nil), keep...)
}

// active lists the profile's passes whose time is not over.
func (p *pagePasses) active(sid string, now time.Time) []pagePass {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.prune(sid, now)
}

// find returns the active pass with this reference.
func (p *pagePasses) find(sid, ref string, now time.Time) (pagePass, bool) {
	for _, x := range p.active(sid, now) {
		if x.Ref == ref {
			return x, true
		}
	}
	return pagePass{}, false
}

// use marks the pass opened, once. It returns the pass, or why it cannot open: "gone" or "used".
func (p *pagePasses) use(sid, ref string, now time.Time) (pagePass, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.prune(sid, now)
	for i, x := range p.m[sid] {
		if x.Ref == ref {
			if x.Used {
				return x, "used"
			}
			p.m[sid][i].Used = true
			return x, ""
		}
	}
	return pagePass{}, "gone"
}

// A pause can start and end between polls. An unused approval can wait, an open visit ends.
func (p *pagePasses) endUsed(sid string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.m[sid]) == 0 {
		return
	}
	keep := p.m[sid][:0]
	for _, pass := range p.m[sid] {
		if !pass.Used {
			keep = append(keep, pass)
		}
	}
	p.m[sid] = keep
}

// take ends the pass with this reference; ok is false when it was not active.
func (p *pagePasses) take(sid, ref string, now time.Time) (pagePass, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.prune(sid, now)
	for i, x := range p.m[sid] {
		if x.Ref == ref {
			p.m[sid] = append(p.m[sid][:i:i], p.m[sid][i+1:]...)
			if len(p.m[sid]) == 0 {
				delete(p.m, sid)
			}
			return x, true
		}
	}
	return pagePass{}, false
}

// siteGrant and pageGrant are the live grants in /v1/state (P2-418). The extension applies them on top of
// the saved lists and never stores them: it drops them when their time ends or the agent stops answering.
type siteGrant struct {
	Site        string `json:"site"`
	RemainingMS int64  `json:"remainingMs"`
}

type pageGrant struct {
	Ref         string `json:"ref"`
	Domain      string `json:"domain"`
	RemainingMS int64  `json:"remainingMs"`
	Used        bool   `json:"used,omitempty"`
}

// liveGrants lists the profile's sites allowed for a while and pages allowed once, for /v1/state.
func (s *Server) liveGrants(a core.Account, now time.Time) ([]siteGrant, []pageGrant) {
	var sites []siteGrant
	var pages []pageGrant
	for _, p := range s.openSites(a, now) {
		sites = append(sites, siteGrant{Site: p.Site, RemainingMS: p.Until.Sub(now).Milliseconds()})
	}
	if s.ruleWait(a, now, false) != "" {
		s.pagePasses.endUsed(a.SID)
	}
	for _, p := range s.pagePasses.active(a.SID, now) {
		pages = append(pages, pageGrant{Ref: p.Ref, Domain: p.Domain, RemainingMS: p.Until.Sub(now).Milliseconds(), Used: p.Used})
	}
	return sites, pages
}

// siteOpen says whether the profile's parent opened the whole site: for a while, or on the saved allow list
// and not on the block list (a listed site covers its subdomains, as in the browser).
func (s *Server) siteOpen(a core.Account, domain string, now time.Time) bool {
	for _, p := range s.openSites(a, now) {
		if p.Site == domain {
			return true
		}
	}
	listed := func(l []string) bool {
		for _, x := range l {
			if domain == x || strings.HasSuffix(domain, "."+x) {
				return true
			}
		}
		return false
	}
	return listed(a.Allow) && !listed(a.Block)
}

// handlePageOpen is the extension opening a page the parent allowed once: the agent checks the rules again
// now, and the pass opens one visit only.
func (s *Server) handlePageOpen(w http.ResponseWriter, r *http.Request, cfg core.Config, acct int) {
	a, now := cfg.Accounts[acct], s.now()
	if v := s.Access.View(cfg, a, now); v != nil && v.Mode == "parent" {
		jsonErr(w, http.StatusForbidden, "unavailable")
		return
	}
	var in struct {
		Ref string `json:"ref"`
	}
	if err := decode(r, &in); err != nil || !pageRefPattern.MatchString(in.Ref) {
		jsonErr(w, http.StatusBadRequest, "body")
		return
	}
	if _, ok := s.pagePasses.find(a.SID, in.Ref, now); !ok {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "reason": "gone"})
		return
	}
	if wait := s.ruleWait(a, now, false); wait != "" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "reason": wait})
		return
	}
	pass, why := s.pagePasses.use(a.SID, in.Ref, now)
	if why != "" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "reason": why})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "domain": pass.Domain, "remainingMs": pass.Until.Sub(now).Milliseconds()})
}

// handlePageEnd is the extension saying the visit is over: the child left the page or closed the tab, or a
// rule took over. The child may ask again; this is no refusal.
func (s *Server) handlePageEnd(w http.ResponseWriter, r *http.Request, cfg core.Config, acct int) {
	var in struct {
		Ref string `json:"ref"`
	}
	if err := decode(r, &in); err != nil || !pageRefPattern.MatchString(in.Ref) {
		jsonErr(w, http.StatusBadRequest, "body")
		return
	}
	s.pagePasses.take(cfg.Accounts[acct].SID, in.Ref, s.now())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// Invalidate pending forms covered by a refusal. An empty path covers the whole site.
func (s *Server) dropPendingPages(sid, domain, path string) {
	for _, q := range s.Store.Requests(sid) {
		if q.Kind == "site" && q.Domain == domain && (path == "" || q.Path == path) {
			s.Store.TakeRequest(sid, q.ID)
		}
	}
}

// refusalItem names what a parent's "No" or "End now" refuses for the rest of the day.
func refusalItem(q store.Request) []string {
	switch {
	case q.Kind == "video":
		return []string{"video", q.VideoID}
	case q.Kind == "time":
		return []string{"time"}
	case q.PageOnce:
		return []string{"page", q.Domain, q.Path}
	}
	return []string{"site", q.Domain}
}

// refusedToday is the parent's refusal today that covers this request: the item itself, or for one page its
// whole site. A refusal of one page leaves the rest of the site, and every other item, free to ask for.
func (s *Server) refusedToday(sid string, q store.Request) string {
	if st := s.Store.Refused(sid, refusalItem(q)...); st != "" {
		return st
	}
	if q.PageOnce {
		return s.Store.Refused(sid, "site", q.Domain)
	}
	return ""
}

// ruleWait names the rule that holds now and that no answer for a while can beat (P2-416, P2-418): "pause",
// "bed", "hw", "time" or "". A page or site counts against browsing time, a video against both limits. The
// same checks as the Now card, on the agent's own clock.
func (s *Server) ruleWait(acct core.Account, now time.Time, video bool) string {
	if paused, _ := acct.PausedAt(now); paused {
		return "pause"
	}
	if acct.BedtimeActiveAt(now) {
		return "bed"
	}
	if acct.HomeworkActive(now) {
		return "hw"
	}
	browse, vmin := acct.LimitsOn(now)
	day := s.Store.Today(acct.SID)
	limits := [][2]int{{browse, day.BrowseSec}}
	if video {
		limits = append(limits, [2]int{vmin, day.VideoSec})
	}
	for _, used := range limits {
		if used[0] < 1440 && (used[0]+day.ExtraMin)*60-used[1] <= 0 {
			return "time"
		}
	}
	return ""
}

// siteWait is the parent page's message when a page or site allowed for a while could not open now; the
// request stays for later.
func (s *Server) siteWait(acct core.Account, now time.Time) string {
	if w := s.ruleWait(acct, now, false); w != "" {
		return "req_wait_site_" + w
	}
	return ""
}

func init() {
	for k, v := range map[string]map[string]string{
		"req_page":      {"en": "%s asks to open this page:", "ka": "%s ითხოვს ამ გვერდის გახსნას:", "ru": "%s просит открыть эту страницу:"},
		"req_page_once": {"en": "Allow this page once", "ka": "ამ გვერდის ერთხელ დაშვება", "ru": "Разрешить эту страницу один раз"},
		"req_page_hint": {"en": "One visit, until %s. Other pages of the site stay blocked.", "ka": "ერთი ვიზიტი, %s-მდე. საიტის სხვა გვერდები დაბლოკილი რჩება.", "ru": "Одно посещение, до %s. Другие страницы сайта остаются заблокированными."},
		"page_active":   {"en": "%s can open this page once, until %s. Pausing the internet, bedtime, homework time and the daily limit still apply.", "ka": "%s ამ გვერდის ერთხელ გახსნას შეძლებს %s-მდე. ინტერნეტის შეჩერება, ძილის დრო, საშინაო დავალების დრო და დღიური ლიმიტი კვლავ მოქმედებს.", "ru": "%s может открыть эту страницу один раз до %s. Приостановка интернета, время сна, время для домашних заданий и дневной лимит по-прежнему действуют."},
		"req_wait_site_pause": {"en": "The internet is paused now, so the page cannot open. The request stays here; answer it after the pause.",
			"ka": "ინტერნეტი ახლა შეჩერებულია, ამიტომ გვერდი ვერ გაიხსნება. მოთხოვნა აქ რჩება; უპასუხეთ შეჩერების დასრულების შემდეგ.",
			"ru": "Интернет сейчас приостановлен, поэтому страница не откроется. Запрос остаётся здесь; ответьте после паузы."},
		"req_wait_site_bed": {"en": "Bedtime is on now, so the page cannot open. The request stays here; answer it after bedtime.",
			"ka": "ახლა ძილის დროა, ამიტომ გვერდი ვერ გაიხსნება. მოთხოვნა აქ რჩება; უპასუხეთ ძილის დროის შემდეგ.",
			"ru": "Сейчас время сна, поэтому страница не откроется. Запрос остаётся здесь; ответьте после времени сна."},
		"req_wait_site_hw": {"en": "It is homework time now, so the page cannot open. The request stays here; answer it after homework time.",
			"ka": "ახლა საშინაო დავალების დროა, ამიტომ გვერდი ვერ გაიხსნება. მოთხოვნა აქ რჩება; უპასუხეთ ამ დროის დასრულების შემდეგ.",
			"ru": "Сейчас время для домашних заданий, поэтому страница не откроется. Запрос остаётся здесь; ответьте, когда оно закончится."},
		"req_wait_site_time": {"en": "Today's time is used up, so the page cannot open. Allowing a page or site adds no time. The request stays here.",
			"ka": "დღევანდელი დრო ამოწურულია, ამიტომ გვერდი ვერ გაიხსნება. გვერდის ან საიტის დაშვება დროს არ ამატებს. მოთხოვნა აქ რჩება.",
			"ru": "Время на сегодня закончилось, поэтому страница не откроется. Разрешение страницы или сайта не добавляет времени. Запрос остаётся здесь."},
	} {
		strs[k] = v
	}
}
