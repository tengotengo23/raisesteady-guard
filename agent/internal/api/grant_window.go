package api

import "time"

// Check both clocks. A sleep may advance only the wall clock. Adjusting
// that clock must never grant additional running time.
type grantWindow struct {
	start, deadline time.Time
}

func newGrantWindow(now time.Time, ttl time.Duration) grantWindow {
	return grantWindow{start: now.Round(0), deadline: time.Now().Add(ttl)}
}

func (w grantWindow) valid(now, end time.Time) bool {
	wall := now.Round(0)
	return !wall.Before(w.start) && wall.Before(end.Round(0)) && w.running(time.Now())
}

// On systems where the monotonic clock stops on suspend, a brief sleep
// can otherwise leave a parent signed in. Also expire on a clock step.
func (w grantWindow) running(real time.Time) bool {
	remaining := w.deadline.Sub(real)
	wallRemaining := w.deadline.Round(0).Sub(real.Round(0))
	return remaining > 0 && wallRemaining > 0 && (remaining-wallRemaining).Abs() < time.Second
}
