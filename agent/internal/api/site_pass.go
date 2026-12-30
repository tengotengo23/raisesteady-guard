package api

import (
	"sort"
	"strings"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
)

// A site allowed for a while (P2-416, G11): one answer to "may I open this site?" that needs no permanent
// grant. Until the time ends (at most one hour, never past midnight) /v1/state lists the site under "sites",
// apart from the parent's saved allow and block lists, which never change (P2-418: earlier versions folded it
// into those lists, so an extension that lost the agent kept a copy of the grant, and homework time let it
// open). The extension lets the site through only while the agent answers and the time lasts, and sends a
// page that is no longer allowed back to the block page. A pause, bedtime, homework time and the day's limit
// still win, and so does a block the parent adds after allowing the site. Nothing is saved: a restart ends
// the time early, never late.

const siteFor = time.Hour

type sitePass struct {
	Site   string
	Until  time.Time
	lifted []string // only blocks already present when the parent answered
}

type sitePasses struct {
	mu sync.Mutex
	m  map[string]map[string]sitePass // account SID → site → pass
}

// siteEnd is the latest end a site allowed now may have: one hour on, rounded down to the minute so the
// button's "until 16:05" is exact, or midnight if that comes first.
func siteEnd(now time.Time) time.Time {
	y, mo, d := now.Date()
	end := now.Add(siteFor).Truncate(time.Minute)
	if midnight := time.Date(y, mo, d+1, 0, 0, 0, 0, now.Location()); end.After(midnight) {
		return midnight
	}
	return end
}

func (p *sitePasses) issue(sid, site string, until time.Time, block []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.m == nil {
		p.m = map[string]map[string]sitePass{}
	}
	if p.m[sid] == nil {
		p.m[sid] = map[string]sitePass{}
	}
	p.m[sid][site] = sitePass{site, until, append([]string(nil), block...)}
}

// revoke ends the time at once; false when the site was not open (already ended, or never allowed).
func (p *sitePasses) revoke(sid, site string, now time.Time) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	pass, ok := p.m[sid][site]
	delete(p.m[sid], site)
	return ok && now.Before(pass.Until)
}

// active lists sites by name. A new matching block ends the grant even if that block is later removed.
func (p *sitePasses) active(sid string, now time.Time, block []string) []sitePass {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []sitePass
	for site, pass := range p.m[sid] {
		blocked := false
		for _, d := range block {
			if (site == d || strings.HasSuffix(site, "."+d)) && !containsStr(pass.lifted, d) {
				blocked = true
				break
			}
		}
		if blocked || !now.Before(pass.Until) {
			delete(p.m[sid], site)
			continue
		}
		out = append(out, pass)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Site < out[j].Site })
	return out
}

// openSites is what the profile may open for now: a site the parent blocked after allowing it stays closed.
func (s *Server) openSites(a core.Account, now time.Time) []sitePass {
	return s.sitePasses.active(a.SID, now, a.Block)
}

func init() {
	for k, v := range map[string]map[string]string{
		"req_hour":    {"en": "Allow the whole site until %s", "ka": "მთელი საიტის დაშვება %s-მდე", "ru": "Разрешить весь сайт до %s"},
		"site_active": {"en": "%s can open all of %s until %s. Pausing the internet, bedtime, homework time and the daily limit still apply.", "ka": "პროფილისთვის „%s“ მთელ საიტზე (%s) წვდომა დაშვებულია %s-მდე. ინტერნეტის შეჩერება, ძილის დრო, საშინაო დავალების დრო და დღიური ლიმიტი კვლავ მოქმედებს.", "ru": "Для профиля «%s» открыт весь сайт %s до %s. Приостановка интернета, время сна, время для домашних заданий и дневной лимит по-прежнему действуют."},
		"site_stop":   {"en": "End now", "ka": "ახლავე დასრულება", "ru": "Завершить сейчас"},
	} {
		strs[k] = v
	}
}
