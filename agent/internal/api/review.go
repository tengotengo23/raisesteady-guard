package api

import "net/http"

type PolicyChoice struct {
	Path, Value, Seen string
	Undo              bool
}

func (s *Server) canReview(r *http.Request) bool {
	return s.AdminConnection != nil && s.AdminConnection(r.RemoteAddr, s.Port)
}
func (s *Server) handlePolicy(w http.ResponseWriter, r *http.Request, lang string, _ *session, _ string) {
	if !s.canReview(r) || s.DecidePolicy == nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if err := s.DecidePolicy(r.PostForm.Get("decision"), r.PostForm.Get("seen")); err != nil {
		s.redirect(w, r, lang, "err", "policyReviewError", "sec", "browsers")
		return
	}
	s.redirect(w, r, lang, "ok", "saved", "sec", "browsers")
}
