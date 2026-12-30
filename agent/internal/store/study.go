package store

// Clearing the seven-day report never resets today's allowance.
func (s *Store) StudyReport(sid string) (int, map[string]int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	counts := make(map[string]int)
	used := 0
	for ago := 0; ago < 7; ago++ {
		if d := s.data.Accounts[sid][DayKey(now.AddDate(0, 0, -ago))]; d != nil {
			if ago == 0 {
				used = d.StudyUsed
			}
			for category, n := range d.Study {
				counts[category] += n
			}
		}
	}
	return used, counts
}

// Reserve before making a request, even across tabs. Safety guidance is free.
func (s *Store) StudyTurn(sid, subject, category string, limit int) (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	day := s.day(sid, s.Now())
	if day.Study == nil {
		day.Study = map[string]int{}
	}
	if category != "" && day.Study[category] < 50 {
		day.Study[category]++
		s.dirty = true
	}
	if subject != "" {
		if day.StudyUsed >= limit {
			return 0, false
		}
		day.StudyUsed++
		day.Study[subject]++
		s.dirty = true
	}
	return max(0, limit-day.StudyUsed), true
}
