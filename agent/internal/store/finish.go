package store

import (
	"time"

	"raisesteady-guard/agent/internal/core"
)

// A single sequence per protected account and local day, shared across
// browsers. This is elapsed time. It never adds to the PC game allowance.
var finishSteps = [...]int{5, 3, 1}

type Finish struct {
	Used  int   `json:"used"`
	Next  int   `json:"next,omitempty"`
	Until int64 `json:"until,omitempty"`
	Self  bool  `json:"self,omitempty"`
	Short bool  `json:"short,omitempty"`
}

// FinishCutoff bounds short time grants and supervised viewing alike.
func FinishCutoff(a core.Account, now time.Time) time.Time {
	year, month, day := now.Date()
	end := time.Date(year, month, day+1, 0, 0, 0, 0, now.Location())
	bed := a.NightBedtime(now.Weekday())
	if start := core.MinuteOf(bed.Start); start >= 0 && bed.Start != bed.End {
		at := time.Date(year, month, day, start/60, start%60, 0, 0, now.Location())
		if at.After(now) && at.Before(end) {
			end = at
		}
	}
	if a.Homework.On && core.IsSchoolDay(now.Weekday()) {
		start := core.MinuteOf(a.Homework.Start)
		at := time.Date(year, month, day, start/60, start%60, 0, 0, now.Location())
		if at.After(now) && at.Before(end) {
			end = at
		}
	}
	return end
}

func (d Day) Finish(a core.Account, now time.Time) *Finish {
	f := &Finish{Used: d.FinishStep, Self: a.FinishSelf}
	if paused, _ := a.PausedAt(now); paused || a.BedtimeActiveAt(now) || a.HomeworkActive(now) {
		return f
	}
	if d.FinishUntil > now.UnixMilli() {
		if !d.FinishByChild || a.FinishSelf {
			f.Until = min(d.FinishUntil, FinishCutoff(a, now).UnixMilli())
		}
		return f
	}
	if d.FinishStep < 0 || d.FinishStep >= len(finishSteps) {
		return f
	}
	browse, video := a.LimitsOn(now)
	if (browse > 0 && d.BrowseSec >= (browse+d.ExtraMin)*60) || (video > 0 && d.VideoSec >= (video+d.ExtraMin)*60) {
		f.Next = finishSteps[d.FinishStep]
		f.Short = FinishCutoff(a, now).Before(now.Add(time.Duration(f.Next) * time.Minute))
	}
	return f
}

// The browser supplies the day and expected step. A delayed double click
// cannot spend the next step. Persist the deadline and request together.
func (s *Store) StartFinish(a core.Account, day string, minutes int, self bool, requestID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	if minutes <= 0 || day != DayKey(now) || self && (!a.FinishSelf || requestID != "") {
		return false
	}
	d := s.day(a.SID, now)
	if d.Finish(a, now).Next != minutes {
		return false
	}
	before := *d
	old := s.data.Requests[a.SID]
	if requestID != "" {
		found := false
		for i, r := range old {
			if r.ID == requestID && r.Kind == "time" {
				s.data.Requests[a.SID] = append(old[:i:i], old[i+1:]...)
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	d.FinishStep++
	d.FinishByChild = self
	d.FinishUntil = min(now.Add(time.Duration(minutes)*time.Minute).UnixMilli(), FinishCutoff(a, now).UnixMilli())
	s.dirty = true
	if err := s.saveLocked(); err != nil {
		*d = before
		if requestID != "" {
			s.data.Requests[a.SID] = old
		}
		return false
	}
	return true
}
