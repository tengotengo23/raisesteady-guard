package store

// Only the type of practice and the first attempt count. There are no
// questions, intermediate calculations, answers, names or timestamps.
type Practice struct {
	Guided int `json:"guided,omitempty"`
	Hinted int `json:"hinted,omitempty"`
	// Each independent check is recorded once, even if the child then retries.
	Checks []bool `json:"checks,omitempty"`
	Review bool   `json:"review,omitempty"` // first check was a delayed review
}

type Progress struct {
	Guided, Hinted, First, Checks, Reviews, Remembered int
	Due                                                bool
	Mode                                               string
}

// Trace a skill from unaided checks alone. Two-state Bayesian knowledge
// tracing with deliberately conservative pilot priors. No grades or labels.
// A lucky answer and a slip are possible. A new question is a chance to learn.
func observe(p float64, correct bool) float64 {
	const guess, slip, learn = .18, .12, .12
	a, b := 1-slip, guess
	if !correct {
		a, b = slip, 1-guess
	}
	posterior := p * a / (p*a + (1-p)*b)
	return posterior + (1-posterior)*learn
}

// Tutor applies one event and returns a plan. Serializing the read with
// the write prevents two open tabs from both counting as tomorrow's review.
func (s *Store) Tutor(sid, skill, event string) Progress {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	var out Progress
	p := .35
	for ago := 6; ago >= 0; ago-- {
		day := s.data.Accounts[sid][DayKey(now.AddDate(0, 0, -ago))]
		var row *Practice
		if day != nil {
			row = day.Tutor[skill]
		}
		if ago == 0 {
			out.Due = (out.Checks > 0 || out.Guided > 0) && row == nil
			if event != "plan" {
				if row == nil {
					day = s.day(sid, now)
					if day.Tutor == nil {
						day.Tutor = map[string]*Practice{}
					}
					row = &Practice{}
					day.Tutor[skill] = row
				}
				switch event {
				case "guided", "hinted":
					if row.Guided < 50 {
						row.Guided++
						if event == "hinted" {
							row.Hinted++
						}
					}
				case "first", "retry", "reviewFirst", "reviewRetry":
					if len(row.Checks) < 50 {
						if out.Due && (event == "reviewFirst" || event == "reviewRetry") {
							row.Review = true
						}
						row.Checks = append(row.Checks, event == "first" || event == "reviewFirst")
					}
				}
				out.Due = false
				s.dirty = true
			}
		}
		if row == nil {
			continue
		}
		out.Guided += row.Guided
		out.Hinted += row.Hinted
		for i, ok := range row.Checks {
			out.Checks++
			if ok {
				out.First++
			}
			if i == 0 && row.Review {
				out.Reviews++
				if ok {
					out.Remembered++
				}
			}
			p = observe(p, ok)
		}
	}
	out.Mode = "practice"
	if p < .3 {
		out.Mode = "steps"
	}
	if p > .85 && out.Checks >= 2 {
		out.Mode = "stretch"
	}
	return out
}

// Called before publication or under the store mutex.
func (s *Store) pruneTutor() {
	now := s.Now()
	cut, today := DayKey(now.AddDate(0, 0, -6)), DayKey(now)
	for _, days := range s.data.Accounts {
		for date, day := range days {
			if date != today && day != nil && day.StudyUsed != 0 {
				day.StudyUsed = 0
				s.dirty = true
			}
			if (date < cut || date > today) && day != nil && (day.Tutor != nil || day.Study != nil) {
				day.Study = nil
				day.Tutor = nil
				s.dirty = true
			}
		}
	}
}

func (s *Store) ClearTutor(sid string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, day := range s.data.Accounts[sid] {
		if day != nil && (day.Tutor != nil || day.Study != nil) {
			day.Study = nil
			day.Tutor = nil
			s.dirty = true
		}
	}
}
