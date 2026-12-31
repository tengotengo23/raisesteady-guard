package api

import (
	"net/http"
	"sync"
	"time"

	"raisesteady-guard/agent/internal/core"
	"raisesteady-guard/agent/internal/store"
)

// What happened to a child's request, for the block page (P2-416). The page shows "waiting", "yes",
// "ended", "no" or "ended by your parent" instead of offering the same request again after a reload.
// Answers stay in memory for the current day only. A "No" or "End now" is also kept by the store for the
// rest of the local day (P2-418), so a reload, a second browser or a restart cannot ask again before
// tomorrow. A page asked for once reads "site" when the parent opened the whole site instead. No note,
// parent detail or time of an answer is ever returned.
type requestAnswer struct {
	kind, domain, path, videoID, state, day string
}

type requestAnswers struct {
	mu        sync.Mutex
	byAccount map[string][]requestAnswer
}

const maxAnswers = 20

// note records the parent's answer: "approved", "declined" or "revoked". A newer answer to the same
// request replaces the older one.
func (a *requestAnswers) note(sid string, q store.Request, state string, now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.byAccount == nil {
		a.byAccount = make(map[string][]requestAnswer)
	}
	day := now.Format("2006-01-02")
	keep := make([]requestAnswer, 0, len(a.byAccount[sid])+1)
	for _, x := range a.byAccount[sid] {
		if x.day == day && !(x.kind == q.Kind && x.domain == q.Domain && x.path == q.Path && x.videoID == q.VideoID) {
			keep = append(keep, x)
		}
	}
	keep = append(keep, requestAnswer{kind: q.Kind, domain: q.Domain, path: q.Path, videoID: q.VideoID, state: state, day: day})
	if len(keep) > maxAnswers {
		keep = keep[len(keep)-maxAnswers:]
	}
	a.byAccount[sid] = keep
}

func (a *requestAnswers) last(sid string, q store.Request, now time.Time) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	day := now.Format("2006-01-02")
	for _, x := range a.byAccount[sid] {
		if x.day == day && x.kind == q.Kind && x.domain == q.Domain && x.path == q.Path && x.videoID == q.VideoID {
			return x.state
		}
	}
	return ""
}

func (s *Server) pendingRequest(sid string, q store.Request) bool {
	for _, open := range s.Store.Requests(sid) {
		if open.Kind == q.Kind && open.Domain == q.Domain && open.VideoID == q.VideoID &&
			open.PageOnce == q.PageOnce && open.Path == q.Path && open.Ref == q.Ref {
			return true
		}
	}
	return false
}

// handleRequestState answers the block page: has this exact request been sent, and what did the
// parent say? It needs only the account token and changes nothing.
func (s *Server) handleRequestState(w http.ResponseWriter, r *http.Request, cfg core.Config, acct int) {
	view := s.Access.View(cfg, cfg.Accounts[acct], s.now())
	if view != nil && view.Mode == "parent" {
		jsonErr(w, http.StatusForbidden, "unavailable")
		return
	}
	var in struct {
		VideoID string   `json:"videoId"`
		Kind    string   `json:"kind"`
		Domain  string   `json:"domain"`
		Page    *pageAsk `json:"page"`
	}
	if err := decode(r, &in); err != nil {
		jsonErr(w, http.StatusBadRequest, "body")
		return
	}
	q := store.Request{Kind: in.Kind, Domain: core.NormalizeDomain(in.Domain)}
	switch {
	case in.Kind == "site" && q.Domain != "" && in.Page == nil:
	case in.Kind == "site" && q.Domain != "" && in.Page.valid():
		q.PageOnce, q.Path, q.Ref = true, in.Page.Path, in.Page.Ref
	case in.Kind == "video" && in.Domain == "" && in.Page == nil && videoIDPattern.MatchString(in.VideoID):
		q.VideoID = in.VideoID
	case in.Kind == "time" && in.Page == nil:
		q.Domain = ""
	default:
		jsonErr(w, http.StatusBadRequest, "request")
		return
	}
	s.requestMu.Lock()
	defer s.requestMu.Unlock()
	a, now := cfg.Accounts[acct], s.now()
	if s.pendingRequest(a.SID, q) {
		writeJSON(w, http.StatusOK, map[string]any{"state": "pending"})
		return
	}
	if q.Kind == "site" && !q.PageOnce && s.siteOpen(a, q.Domain, now) {
		writeJSON(w, http.StatusOK, map[string]any{"state": "none", "siteOpen": true})
		return
	}
	if q.Kind == "video" {
		if p := s.videoPasses.active(a, now); p != nil && p.VideoID == q.VideoID {
			writeJSON(w, http.StatusOK, map[string]any{"state": "approved", "remainingMs": p.RemainingMS})
			return
		}
		// Watch together (P2-418): the parent's supervised grant lives in AccessGate, not among the ordinary
		// passes, so the page read "expired" while it was active. This reads that grant; it never makes one.
		if view != nil && view.Supervised && view.video == q.VideoID {
			writeJSON(w, http.StatusOK, map[string]any{"state": "approved", "remainingMs": int64(view.Seconds) * 1000})
			return
		}
	}
	if q.PageOnce {
		// Only the reference the extension made for this page can open it, once (P2-418).
		if p, ok := s.pagePasses.find(a.SID, q.Ref, now); ok && p.Domain == q.Domain && p.Path == q.Path {
			if p.Used {
				writeJSON(w, http.StatusOK, map[string]any{"state": "expired"})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"state": "approved", "remainingMs": p.Until.Sub(now).Milliseconds()})
			return
		}
		// The parent opened the whole site instead, for a while or for good: the page itself loads now.
		if s.siteOpen(a, q.Domain, now) {
			writeJSON(w, http.StatusOK, map[string]any{"state": "site"})
			return
		}
	}
	if st := s.refusedToday(a.SID, q); st != "" {
		writeJSON(w, http.StatusOK, map[string]any{"state": st})
		return
	}
	state := s.answers.last(a.SID, q, now)
	switch {
	case state == "approved" && (q.Kind == "video" || q.PageOnce):
		state = "expired" // The pass ran out, was used, was replaced or the agent restarted.
	case state == "declined" || state == "revoked":
	default:
		state = "none" // An allowed site or extra time needs no message: the page itself changes.
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state})
}

// videoWait (P2-416): a video approval never beats a pause, bedtime or homework time, and it adds no time.
// While one of them holds, the 15 minutes would run out unseen; the parent page says why and keeps the
// request for later.
func (s *Server) videoWait(acct core.Account, now time.Time) string {
	if w := s.ruleWait(acct, now, true); w != "" {
		return "req_wait_" + w
	}
	return ""
}
