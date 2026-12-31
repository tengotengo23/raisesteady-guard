package update

// How updates fare on a family's computer: on for an hour or two, without a
// network at first, with a clock that was wrong, or with a new version that
// falls over. Every wait only moves a make-believe clock.

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

// via is a way to the server that a test can disturb.
type via func(*http.Request) (*http.Response, error)

func (f via) RoundTrip(q *http.Request) (*http.Response, error) { return f(q) }

// network reaches the rig's server while up says so.
func (r *rig) network(up func() bool) *http.Client {
	return newClient(via(func(q *http.Request) (*http.Response, error) {
		if !up() {
			return nil, &net.DNSError{Err: "no such host", Name: q.URL.Hostname(), IsNotFound: true}
		}
		return r.srv.Client().Transport.RoundTrip(q)
	}))
}

// whole is what the package list says about the running version, in the tests
// that set it.
var whole func() bool

// on is one session: the computer is switched on at r.clock and off after
// long. Its network is there after dark. The session also ends when a setup
// was started, because that stops the service.
func (r *rig) on(dir, version string, long, dark time.Duration) {
	r.t.Helper()
	start, setups, waits := r.clock, r.nInstalls(), 0
	ctx, off := context.WithCancel(context.Background())
	defer off()
	u := r.updater(dir, version)
	if whole != nil {
		u.listed = func(string, string) bool { return whole() }
	}
	u.client = r.network(func() bool { return r.clock.Sub(start) >= dark })
	u.sleep = func(_ context.Context, d time.Duration) bool {
		if waits++; waits > 1000 {
			r.t.Fatal("the updater does not rest")
		}
		if r.nInstalls() > setups {
			off()
			return false
		}
		if left := start.Add(long).Sub(r.clock); d >= left {
			r.clock = r.clock.Add(left)
			off()
			return false
		}
		r.clock = r.clock.Add(max(d, 0))
		return true
	}
	u.Run(ctx)
}

// A computer for Saturdays. One Saturday it had no network. On every later one
// the next try is long over when the computer starts, and the network needs a
// moment.
func TestComputerForSaturdaysFindsUpdatesAgain(t *testing.T) {
	r := newRig(t, "0.9.0")
	r.publish("0.9.0", payload(10), nil)
	dir := t.TempDir()
	r.on(dir, "0.9.0", 40*time.Minute, time.Hour)
	for range 8 {
		r.clock = r.clock.Add(7 * 24 * time.Hour)
		r.on(dir, "0.9.0", 2*time.Hour, 20*time.Second)
	}
	u := r.updater(dir, "0.9.0")
	if s := u.Status(); s.Failing || r.clock.Sub(s.LastCheck) > 24*time.Hour {
		t.Fatalf("no check got through in eight weeks: %+v", u.st)
	}
}

// A notebook that is only closed and opened. On Windows a wait that ran out
// while it slept ends the moment it wakes up, before its network is back.
func TestCheckRightAfterWakingUp(t *testing.T) {
	const day, evening = 24 * time.Hour, 45 * time.Minute
	r := newRig(t, "0.9.0")
	r.publish("0.9.0", payload(10), nil)
	first := r.clock
	open := func() time.Duration { return r.clock.Sub(first) % day } // since the notebook was opened today
	ctx, off := context.WithCancel(context.Background())
	defer off()
	r.u.client = r.network(func() bool { return open() >= 20*time.Second })
	r.u.sleep = func(_ context.Context, d time.Duration) bool {
		r.clock = r.clock.Add(max(d, 0))
		if o := open(); o >= evening {
			r.clock = r.clock.Add(day - o)
		}
		if r.clock.Sub(first) > 10*day {
			off()
			return false
		}
		return true
	}
	r.u.Run(ctx)
	if s := r.u.Status(); s.Failing || r.clock.Sub(s.LastCheck) > 2*day {
		t.Fatalf("after ten evenings the last check is from %s: %+v", s.LastCheck, r.u.st)
	}
}

// A clock that was far ahead must not hold updates back once it is right.
func TestClockThatWasAhead(t *testing.T) {
	t.Run("a check failed then", func(t *testing.T) {
		r := newRig(t, "0.9.0")
		r.publish("0.9.0", payload(10), nil)
		dir, right := t.TempDir(), r.clock
		r.clock = right.AddDate(5, 0, 0)
		r.on(dir, "0.9.0", 40*time.Minute, time.Hour) // no certificate is valid in that year
		r.clock = right.Add(time.Hour)
		r.on(dir, "0.9.0", 3*time.Hour, 20*time.Second)
		if u := r.updater(dir, "0.9.0"); u.Status().LastCheck.IsZero() {
			t.Fatalf("no check in three hours: %+v", u.st)
		}
	})
	t.Run("put right while Guard runs", func(t *testing.T) {
		r := newRig(t, "0.9.0")
		r.publish("0.9.0", payload(10), nil)
		right, waits := r.clock, 0
		r.clock = right.AddDate(5, 0, 0)
		ctx, off := context.WithCancel(context.Background())
		defer off()
		r.u.client = r.network(func() bool { return r.clock.Before(right.AddDate(1, 0, 0)) })
		r.u.sleep = func(_ context.Context, d time.Duration) bool {
			r.clock = r.clock.Add(max(d, 0))
			if r.u.st.Failures > 0 && r.clock.After(right.AddDate(1, 0, 0)) {
				r.clock = right.Add(time.Hour)
			}
			if waits++; waits > 8 || r.clock.After(right.AddDate(1, 0, 0)) && r.u.st.Failures > 0 {
				off()
				return false
			}
			return true
		}
		r.u.Run(ctx)
		if s := r.u.Status(); s.LastCheck.IsZero() || s.LastCheck.After(right.AddDate(1, 0, 0)) {
			t.Fatalf("no check with the right clock: %+v", r.u.st)
		}
	})
	t.Run("an update was not finished then", func(t *testing.T) {
		r := newRig(t, "0.9.0")
		r.publish("0.9.1", payload(300), nil)
		dir, right := t.TempDir(), r.clock
		r.clock = right.AddDate(0, 2, 0)
		r.on(dir, "0.9.0", time.Hour, 20*time.Second)
		if r.nInstalls() != 1 {
			t.Fatalf("installs = %d", r.nInstalls())
		}
		r.clock = right.Add(time.Hour)
		r.on(dir, "0.9.0", 4*time.Hour, 20*time.Second) // still the old version
		if r.nInstalls() != 2 {
			t.Fatalf("not tried again in four hours: %+v", r.updater(dir, "0.9.0").st)
		}
	})
}

// The setup watches a new version for up to 25 seconds and brings the old one
// back when it does not stay up. The old one must then find the update
// unfinished. Taken for done, it would be downloaded and tried again two
// minutes after every start, and the service would stop each time.
func TestVersionThatDoesNotStayUp(t *testing.T) {
	r := newRig(t, "0.9.0")
	r.publish("0.9.1", payload(300), nil)
	dir, end := t.TempDir(), r.clock.Add(3*24*time.Hour)
	for r.clock.Before(end) && r.nInstalls() < 200 {
		before := r.nInstalls()
		r.on(dir, "0.9.0", end.Sub(r.clock), 20*time.Second)
		if r.nInstalls() > before {
			r.on(dir, "0.9.1", 25*time.Second, 0)
		}
	}
	if n := r.nInstalls(); n < 3 || n > 6 {
		t.Fatalf("%d tries in %s", n, 3*24*time.Hour-end.Sub(r.clock))
	}
	if s := r.updater(dir, "0.9.0").Status(); !s.LastUpdate.IsZero() || !s.Failing {
		t.Fatalf("the parent page does not know it: %+v", s)
	}
	// The next try stays up: that is an update.
	before := r.nInstalls()
	if r.on(dir, "0.9.0", 48*time.Hour, 20*time.Second); r.nInstalls() != before+1 {
		t.Fatal("no further try")
	}
	r.on(dir, "0.9.1", 10*time.Minute, 20*time.Second)
	u := r.updater(dir, "0.9.1")
	if s := u.Status(); s.LastUpdate.IsZero() || s.Failing || u.st.Pending != "" || r.clock.Sub(s.LastCheck) > 10*time.Minute {
		t.Fatalf("not recorded: %+v", u.st)
	}
}

// Switching the computer off in the middle of a check is no failed check.
func TestSwitchedOffDuringACheck(t *testing.T) {
	r := newRig(t, "0.9.0")
	r.publish("0.9.1", payload(300), nil)
	ctx, off := context.WithCancel(context.Background())
	r.u.client = newClient(via(func(q *http.Request) (*http.Response, error) {
		if strings.HasPrefix(q.URL.Path, "/releases/") {
			off()
		}
		return r.srv.Client().Transport.RoundTrip(q)
	}))
	if err := r.u.Check(ctx); err == nil {
		t.Fatal("check passed")
	}
	if u := r.updater(r.u.dir, "0.9.0"); u.st.Failures != 0 || u.st.Pending != "" || u.wait(true) != startDelay {
		t.Fatalf("state %+v", u.st)
	}
	r.noFinalFile()
}

// The line breaks in the middle of the download: nothing is installed, and the
// next try starts from the beginning.
func TestLineBreaksDuringTheDownload(t *testing.T) {
	r := newRig(t, "0.9.0")
	content := payload(5000)
	r.publish("0.9.1", content, nil)
	good := r.u.client
	r.u.client = newClient(via(func(q *http.Request) (*http.Response, error) {
		resp, err := r.srv.Client().Transport.RoundTrip(q)
		if err == nil && strings.HasPrefix(q.URL.Path, "/releases/") {
			resp.Body = struct {
				io.Reader
				io.Closer
			}{io.MultiReader(io.LimitReader(resp.Body, 4000), iotest.ErrReader(io.ErrUnexpectedEOF)), resp.Body}
		}
		return resp, err
	}))
	if err := r.u.Check(context.Background()); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("err = %v", err)
	}
	if r.nInstalls() != 0 || r.u.st.Failures != 1 || r.u.st.Pending != "" {
		t.Fatalf("installs=%d state %+v", r.nInstalls(), r.u.st)
	}
	r.noFinalFile()
	r.u.client = good
	if err := r.u.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(r.installs) != 1 || r.installs[0] != "exe:"+string(content) {
		t.Fatalf("installs = %d", len(r.installs))
	}
}

// The power went out during a download: what lies there is never installed.
func TestLeftoversOfAnEarlierDownload(t *testing.T) {
	r := newRig(t, "0.9.0")
	content := payload(700)
	r.publish("0.9.1", content, nil)
	if err := os.MkdirAll(r.u.updatesDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".part-1", fileNames["exe"]} {
		if err := os.WriteFile(filepath.Join(r.u.updatesDir(), name), content[:300], 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.u.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(r.installs) != 1 || r.installs[0] != "exe:"+string(content) {
		t.Fatalf("installs = %d", len(r.installs))
	}
	if ents, err := os.ReadDir(r.u.updatesDir()); err != nil || len(ents) != 1 {
		t.Fatalf("updates folder: %v %v", ents, err)
	}
}

// A release without a file for this computer, or a copy whose kind of package
// is not known, changes nothing.
func TestNoFileForThisComputer(t *testing.T) {
	r := newRig(t, "0.9.0")
	r.publish("0.9.1", payload(300), nil)
	r.u.target = func() (string, string, error) { return "linux-arm64-rpm", "rpm", nil }
	if err := r.u.Check(context.Background()); err == nil || !strings.Contains(err.Error(), "no file for linux-arm64-rpm") {
		t.Fatalf("err = %v", err)
	}
	r.u.target = func() (string, string, error) { return "", "", errors.New("unknown kind of package") }
	if err := r.u.Check(context.Background()); err == nil || !strings.Contains(err.Error(), "unknown kind") {
		t.Fatalf("err = %v", err)
	}
	if r.downloads() != 0 || r.nInstalls() != 0 || r.u.st.Pending != "" || r.u.st.Failures != 2 {
		t.Fatalf("downloads=%d installs=%d state %+v", r.downloads(), r.nInstalls(), r.u.st)
	}
	r.noFinalFile()
}

// A power cut in an update can leave the new version running while the package
// list still waits for the end of its installation. apt then refuses every
// other package on the computer, and nobody at home knows why.
func TestUpdateThatAPowerCutBrokeOff(t *testing.T) {
	defer func() { whole = nil }()
	start := func(t *testing.T) (*rig, string) {
		r := newRig(t, "0.9.0")
		r.publish("0.9.1", payload(300), nil)
		dir := t.TempDir()
		whole = func() bool { return false }
		if r.on(dir, "0.9.0", time.Hour, 20*time.Second); r.nInstalls() != 1 {
			t.Fatalf("%d installs of the new version", r.nInstalls())
		}
		return r, dir
	}
	t.Run("the same version once more ends it", func(t *testing.T) {
		r, dir := start(t)
		whole = func() bool { return r.nInstalls() > 1 }
		r.on(dir, "0.9.1", 3*time.Hour, 20*time.Second) // until the second installation stops the service
		if n := r.nInstalls(); n != 2 || r.installs[0] != r.installs[1] {
			t.Fatalf("%d installs", n)
		}
		r.on(dir, "0.9.1", 7*24*time.Hour, 20*time.Second)
		u := r.updater(dir, "0.9.1")
		if s := u.Status(); r.nInstalls() != 2 || s.Failing || s.LastUpdate.IsZero() || u.st.Failures != 0 || u.st.Pending != "" {
			t.Fatalf("%d installs, %+v", r.nInstalls(), u.st)
		}
		if ents, _ := os.ReadDir(u.updatesDir()); len(ents) != 0 {
			t.Fatalf("a download is left: %v", ents)
		}
	})
	t.Run("a computer that is never on for an hour", func(t *testing.T) {
		r, dir := start(t)
		whole = func() bool { return r.nInstalls() > 1 }
		for range 3 {
			r.on(dir, "0.9.1", 25*time.Minute, 20*time.Second)
			r.clock = r.clock.Add(23 * time.Hour)
		}
		if u := r.updater(dir, "0.9.1"); r.nInstalls() != 2 || u.st.Failures != 0 {
			t.Fatalf("%d installs, %+v", r.nInstalls(), u.st)
		}
	})
	t.Run("earlier failures do not hold it back", func(t *testing.T) {
		r, dir := start(t)
		u := r.updater(dir, "0.9.1")
		u.st.Failures, u.st.LastErr = 7, "manifest: no such host"
		u.save()
		whole = func() bool { return r.nInstalls() > 1 }
		if r.on(dir, "0.9.1", 2*time.Hour, 20*time.Second); r.nInstalls() != 2 {
			t.Fatalf("no second installation within two hours: %+v", r.updater(dir, "0.9.1").st)
		}
	})
	t.Run("a list that stays unfinished", func(t *testing.T) {
		r, dir := start(t)
		for end := r.clock.Add(3 * 24 * time.Hour); r.clock.Before(end) && r.nInstalls() < 200; {
			r.on(dir, "0.9.1", end.Sub(r.clock), 20*time.Second)
		}
		if n := r.nInstalls(); n < 3 || n > 6 {
			t.Fatalf("%d installs in three days", n)
		}
		if s := r.updater(dir, "0.9.1").Status(); !s.Failing {
			t.Fatalf("the parent page does not know it: %+v", s)
		}
	})
	t.Run("installed by hand", func(t *testing.T) { // no update is on record
		r := newRig(t, "0.9.1")
		r.publish("0.9.1", payload(300), nil)
		dir := t.TempDir()
		whole = func() bool { return r.nInstalls() > 0 }
		r.on(dir, "0.9.1", 2*time.Hour, 20*time.Second)
		r.on(dir, "0.9.1", 24*time.Hour, 20*time.Second)
		if u := r.updater(dir, "0.9.1"); r.nInstalls() != 1 || u.st.Failures != 0 {
			t.Fatalf("%d installs, %+v", r.nInstalls(), u.st)
		}
	})
	t.Run("an older version is not taken for it", func(t *testing.T) {
		r := newRig(t, "0.9.1")
		r.publish("0.9.0", payload(300), nil)
		whole = func() bool { return false }
		if r.on(t.TempDir(), "0.9.1", 24*time.Hour, 20*time.Second); r.nInstalls() != 0 || r.downloads() != 0 {
			t.Fatalf("%d installs, %d downloads of an older version", r.nInstalls(), r.downloads())
		}
	})
}
