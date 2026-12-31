package api

import (
	"regexp"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
)

var videoIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

const videoDuration = 15 * time.Minute

// A pass is bound to the current account and lives in memory only. No
// browser policy, site allow-list or daily allowance changes when issued.
type videoPass struct {
	VideoID     string `json:"videoId"`
	Until       int64  `json:"until"`       // Unix milliseconds
	RemainingMS int64  `json:"remainingMs"` // Relative deadline, even with different device clocks.
	token       string
	issued      time.Time
}

type videoPasses struct {
	mu        sync.Mutex
	byAccount map[string]videoPass
}

func (p *videoPasses) issue(a core.Account, videoID string, now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !videoIDPattern.MatchString(videoID) {
		return
	}
	if p.byAccount == nil {
		p.byAccount = make(map[string]videoPass)
	}
	p.byAccount[a.SID] = videoPass{VideoID: videoID, Until: now.Add(videoDuration).UnixMilli(), token: a.Token, issued: now}
}

func (p *videoPasses) active(a core.Account, now time.Time) *videoPass {
	p.mu.Lock()
	defer p.mu.Unlock()
	v, ok := p.byAccount[a.SID]
	if !ok {
		return nil
	}
	now = notBefore(now, v.issued)
	// A suspend can advance wall time while elapsed time stands still.
	v.RemainingMS = min(v.Until-now.UnixMilli(), (videoDuration - now.Sub(v.issued)).Milliseconds())
	if v.token != a.Token || now.Before(v.issued) || now.UnixMilli() < v.issued.UnixMilli() || v.RemainingMS <= 0 {
		delete(p.byAccount, a.SID)
		return nil
	}
	return &v
}

func (p *videoPasses) revoke(a core.Account, id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	v, ok := p.byAccount[a.SID]
	if !ok || v.token != a.Token || v.VideoID != id {
		return false
	}
	delete(p.byAccount, a.SID)
	return true
}
